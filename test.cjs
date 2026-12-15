'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createServer } = require('node:https');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { Builder, By } = require('selenium-webdriver');
const { Local } = require('browserstack-local');

const output = path.resolve('results');
const port = 8443;
const origin = 'https://bs-local.com:' + port;
function serve(dist) {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'iphone-'));
  const key = path.join(tmp, 'key');
  const cert = path.join(tmp, 'cert');
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',key,
    '-out',cert,'-subj','/CN=bs-local.com','-addext','subjectAltName=DNS:bs-local.com,IP:127.0.0.1'], {stdio:'ignore'});
  const tls = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(tmp, {recursive:true});
  const files = new Map();
  for (const name of fs.readdirSync(dist, {recursive:true})) {
    const file = path.join(dist, name);
    if (fs.lstatSync(file).isFile()) files.set('/'+name, file);
  }
  const policy = fs.readFileSync(files.get('/_headers'),'utf8').match(/Content-Security-Policy: (.+)/)[1];
  assert(!policy.includes('https:') && policy.includes("connect-src 'self'"));
  const types = {'.js':'text/javascript','.css':'text/css','.ttf':'font/ttf','.woff2':'font/woff2',
    '.html':'text/html','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml'};
  return createServer(tls, (req,res) => {
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('Cache-Control','no-store');
    const url = new URL(req.url, origin);
    if (url.pathname === '/qa-start') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><title>MYRAVA QA</title>Fixture');
    }
    const file = files.get(decodeURI(url.pathname)) || (req.headers.accept?.includes('text/html') ? files.get('/index.html') : null);
    if (!file) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    if (file.endsWith('.js') && req.headers['accept-encoding']?.includes('gzip')) {
      res.setHeader('Content-Encoding','gzip');
      fs.createReadStream(file).pipe(require('node:zlib').createGzip()).pipe(res);
    } else fs.createReadStream(file).pipe(res);
  });
}

// Runs only against the isolated, unconfigured preview. No real account or remote API.
async function exercise(ui, url) {
  const {goto, run, wait, click, enter, snap} = ui;
  await goto(url+'/qa-start');
  console.log('QA: OS',await run("return navigator.userAgent.match(/(?:OS|Android) [0-9_]+/)?.[0]"));
  if (!await run("return document.title==='MYRAVA QA'")) {
    console.log("QA: unexpected page title, cert, connection",await run("return [document.title.slice(0,50),/certificate|private|secure/i.test(document.body.innerText),/connect|reached/i.test(document.body.innerText)]"));
    throw Error('Local TLS unavailable');
  }
  console.log('QA: secure fixture, web locks',await run("return [document.title==='MYRAVA QA',isSecureContext,!!navigator.locks]"));

  const today = await run(`
    if (document.title !== 'MYRAVA QA') throw Error('Expected isolated page');
    const d = new Date(), day = [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
    localStorage.setItem('myrava.device.v1.guest:nc.profile',JSON.stringify({
      sex:'female', yearOfBirth:1990,dateOfBirth:'1990-01-01',heightCm:170,weightKg:65,initialWeightKg:65,
      goalWeightKg:65,activity:'moderate',diet:'balanced',language:'it',units:'metric',countryCode:'CH',createdAt:day,usageMode:'solo'}));
    localStorage.setItem('myrava.device.v1.guest:nc.foods',JSON.stringify([{id:'apple',name:'Mela test',grams:150,
      calories:80,protein:1,carbs:18,fat:0.5,date:day,createdAt:day,meal:'breakfast',status:'consumed'}]));
    return day;`);
  const capture = async label => {
    // Checks the active controls and viewport; the private BrowserStack session retains video.
    console.log('QA:',label,await run("return [innerWidth,innerHeight,Math.round(visualViewport.height),document.querySelectorAll('[data-testid]').length]"));
    const overlap = await run("return document.documentElement.scrollWidth - window.innerWidth");
    assert.ok(overlap <= 1, label+' horizontal overflow '+overlap);
    console.log('PASS',label);
  };
  await goto(url+'/today');
  await wait('today-energy-value');
  await wait('local-data-notice');
  await ui.acknowledge();
  await ui.hidden('local-data-notice');
  await capture('01-oggi');
  const days = await run(`return Array.from(document.querySelectorAll('[data-testid^="today-week-"]'), el=>({
    date: el.dataset.testid.slice(11), top: el.getBoundingClientRect().top }))`);
  assert.equal(days.length,7);
  assert.ok(days.some(d=>d.date===today));
  assert.ok(Math.max(...days.map(x=>x.top))-Math.min(...days.map(x=>x.top))<2, 'week wrapped');
  const date = days.find(d=>d.date!==today).date;
  const method = async name => {
    const id='addfood-tab-'+name;
    if (!await run("return !!document.querySelector('[data-testid=\""+id+"\"]')?.getClientRects().length")) await click('addfood-method-toggle');
    await click(id);
  };
  await click('today-week-'+date);
  await wait('diary-scroll');
  await capture('02-diario');
  await click('diary-add-lunch');
  await wait('addfood-target-date');
  assert.ok(await run(`return document.querySelector('[data-testid="addfood-target-date"]').textContent.includes('${date}')`));
  await method('manual');
  await click('manual-name');
  await new Promise(r=>setTimeout(r,650));
  await ui.device('keyboard');

  await enter('manual-name','Prova Safari');
  await new Promise(r=>setTimeout(r,500));
  console.log('QA: keyboard [viewport,visual,focused,field inside visible area]',await run(`
    const el=document.querySelector('[data-testid="manual-name"]'),box=el.getBoundingClientRect();
    return [innerHeight,Math.round(visualViewport.height),document.activeElement===el,box.bottom<=visualViewport.height+visualViewport.offsetTop && box.top>=visualViewport.offsetTop];`));
  const screen=Buffer.from(await ui.screen(),'base64');
  console.log('QA: screenshot dimensions',screen.readUInt32BE(16),screen.readUInt32BE(20));
  await run("document.activeElement.blur();window.qaEvents=[];document.addEventListener('visibilitychange',()=>window.qaEvents.push(document.visibilityState))");
  await ui.device('lock');
  await wait('manual-name');
  const events=await run("return window.qaEvents");
  assert.ok(events.includes("hidden") && events.at(-1)==="visible");
  assert.equal(await run(`return document.querySelector('[data-testid="manual-name"]').value`),'Prova Safari');
  console.log("PASS device-lock, visibility and draft",events);
  await method('barcode');
  await wait('barcode-camera-start');
  await run(`localStorage.setItem('myrava.device.v1.guest:nc.customFoods',JSON.stringify([{id:'qa-test',name:'Myrava QA EAN',brand:'QA',barcode:'4006381333931',calories_per_100g:200,protein_per_100g:10,carbs_per_100g:22,fat_per_100g:8,serving_g:50}]))`);
  // Test vector on the app's decoding canvas only. Device feed remains unmodified.
  await run(`
    const orig=CanvasRenderingContext2D.prototype.drawImage;
    window.qaFrames=0;
    CanvasRenderingContext2D.prototype.drawImage=function(src,...args){
      orig.call(this,src,...args);
      if(src!==document.querySelector('[data-testid="barcode-camera-video"]'))return;
      window.qaFrames++;
      const bits='00000000000000001010001101010011101011110111101000100101100110101010000101000010100001011101001000010110011010100000000000000000';
      const w=this.canvas.width,h=this.canvas.height,sz=Math.floor(w/bits.length);
      this.fillStyle='#fff';this.fillRect(0,0,w,h);this.fillStyle='#000';
      for(let i=0;i<bits.length;i++)if(bits[i]==='1')this.fillRect(Math.floor((w-bits.length*sz)/2)+i*sz,Math.round(h*.25),sz,Math.round(h*.5));
      window.qaSource=src.srcObject;
    };
  `);
  await click('barcode-camera-start');
  if(ui.permission) await ui.permission();
  for(let i=0;i<26;i++){
    await new Promise(r=>setTimeout(r,500));
    const state=await run(`const vid=document.querySelector('video'), err=document.querySelector('[data-testid="barcode-camera-error"]');
      return [!!document.querySelector('[data-testid="barcode-product-result"]'),vid?.videoWidth||0,vid?.videoHeight||0,!!vid?.srcObject,err?.innerText?.slice(0,120)||''];`);
    if(i===0||i===9||i===25||state[0]||state[4]) console.log('QA: camera',state);
    if(state[0]||state[4])break;
  }
  assert.equal(await run(`return document.querySelector('[data-testid="barcode-manual-input"]').value==='4006381333931'`),true,'Expected EAN-13');
  await wait('barcode-product-result');
  assert.ok(await run(`return document.querySelector('[data-testid="barcode-product-result"]').innerText.includes('Myrava QA EAN')`));
  assert.ok(await run(`return !document.querySelector('video')?.srcObject`));
  assert.ok(await run("return window.qaFrames>0 && window.qaSource && !window.qaSource.active"));
  console.log('PASS EAN-13 canvas test vector matched product, camera tracks stopped');
  await capture('barcode');

}
function selenium(driver) {
  const by = id => By.css('[data-testid="'+id+'"]');
  const visible = async id => driver.executeScript(`const el=document.querySelector('[data-testid="'+arguments[0]+'"]');return el && el.getClientRects().length ? el : false`,id);
  const wait = id => driver.wait(()=>visible(id),22000,'Not visible '+id);
  return {
    device:async action=>{
      const id=(await driver.getSession()).getId();
      const authorization='Basic '+Buffer.from(process.env.BROWSERSTACK_USERNAME+':'+process.env.BROWSERSTACK_ACCESS_KEY).toString('base64');
      async function call(endpoint,data){
        const res=await fetch('https://hub-cloud.browserstack.com/wd/hub/session/'+encodeURIComponent(id)+'/'+endpoint,
           {method:data?'POST':'GET',headers:{authorization,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined,redirect:'error',signal:AbortSignal.timeout(15000)});
        const payload=await res.json().catch(()=>({}));
        return res.ok?payload.value:res.status;
      }
      if(action==='keyboard'){
        const shown=await call('appium/device/is_keyboard_shown');
        console.log('QA: native keyboard',typeof shown==='boolean'||typeof shown==='number'?shown:'unknown');
        const modes=await call('contexts');
        console.log('QA: native context',Array.isArray(modes)?modes.includes('NATIVE_APP'):typeof modes==='number'?modes:'unknown');
      }else{
        await call('appium/device/lock',{seconds:3});
        await driver.sleep(4200);
      }
    },
    screen:()=>driver.takeScreenshot(),
    permission:async()=>{
      try{
        const alert=await driver.switchTo().alert();
        if(/camera|fotocamera/i.test(await alert.getText()))await alert.accept();
      }catch(e){if(e.name!=='NoSuchAlertError')console.log('QA: permission check',e.name)}
    },
    wait, goto: u=>driver.get(u), run: s=>driver.executeScript(s),
    click: async id => {
      console.log('QA: tap',id);
      const el=await wait(id);
      await driver.executeScript('arguments[0].scrollIntoView({block:"center",inline:"nearest"})',el);
      await driver.sleep(220);
      await (await wait(id)).click();
    },
    enter: async (id,v) => (await wait(id)).sendKeys(v),
    acknowledge: async () => (await driver.findElement(By.xpath(`//*[@data-testid="local-data-notice"]//*[normalize-space(text())="Ho capito"]`))).click(),
    confirm: async () => {
      try { await (await driver.switchTo().alert()).accept(); }
      catch (e) { if(e.name!=='NoSuchAlertError')throw e; }
    },
    hidden: id=>driver.wait(()=>driver.executeScript(`return !document.querySelector('[data-testid="'+arguments[0]+'"]')?.getClientRects().length`,id),10000,'Still visible '+id),
    snap: async label => fs.writeFileSync(path.join(output,label+'.png'),await driver.takeScreenshot(),'base64')
  };
}
async function main() {
  const userName = process.env.BROWSERSTACK_USERNAME, accessKey = process.env.BROWSERSTACK_ACCESS_KEY;
  if(!userName || !accessKey) throw Error('Missing Actions secrets');
  fs.mkdirSync(output,{recursive:true});
  const server = serve(path.resolve(process.argv[2]));

  const tunnel = new Local(), localIdentifier = randomUUID();
  const android=process.argv[3]==='Samsung Galaxy S24';
  let driver, connected = false;
  try {
    await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));

    console.log('QA: starting tunnel');
    await new Promise((resolve,reject)=>tunnel.start({key:accessKey,localIdentifier,onlyAutomate:true,forceLocal:true},e=>e?reject(e):resolve()));
    connected = true; console.log('QA: connected');
    driver = await new Builder().usingServer('https://hub-cloud.browserstack.com/wd/hub').withCapabilities({
      browserName:android?'Chrome':'Safari',acceptInsecureCerts:true,
      'bstack:options':{userName,accessKey,deviceName:process.argv[3],osVersion:process.argv[4],realMobile:'true',
        projectName:'Myrava QA',buildName:'iosfix1-'+process.env.GITHUB_RUN_ID,
        sessionName:'Optical decoder canvas unit test',local:true,localIdentifier,video:true,networkLogs:true,networkLogsOptions:{captureContent:false}}
    }).build();
    const caps = await driver.getCapabilities();
    const browser = caps.get('browserName'), platform = caps.get('platformName');
    console.log('Session',browser,platform,caps.get('deviceName'),caps.get('platformVersion'));
    assert.match(browser,android?/chrome/i:/safari/i);
    assert.ok(await driver.executeScript("return navigator.userAgent.includes(arguments[0])",android?'Android':'iPhone'));
    await exercise(selenium(driver),origin);
    await driver.executeScript('browserstack_executor: '+JSON.stringify({action:'setSessionStatus',arguments:{status:'passed',reason:'Navigation checks passed'}}));
  } catch(e) {
    if(driver) {
      console.log('QA: status',await driver.executeScript("return [document.readyState, document.body.innerText.length,document.querySelectorAll('[data-testid]').length,innerWidth]").catch(()=>null));
      await driver.executeScript('browserstack_executor: '+JSON.stringify({action:'setSessionStatus',arguments:{status:'failed',reason:'See Actions QA results'}})).catch(()=>{});
    }
    throw e;
  } finally {
    if(driver) await driver.quit().catch(()=>{});
    if(connected) await new Promise(resolve=>tunnel.stop(resolve));
    server.close();
  }
}
module.exports={serve,exercise};
if(require.main===module) main().catch(e=>{
  let message=String(e.message);
  for(const secret of [process.env.BROWSERSTACK_USERNAME,process.env.BROWSERSTACK_ACCESS_KEY]) if(secret) message=message.replaceAll(secret,'***');
  console.error('QA: error',e.name,message.replace(/https?:\/\/\S+/g,'[url]').slice(0,180)); process.exitCode=1;
});
