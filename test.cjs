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
  await enter('manual-name','Prova Safari');
  await new Promise(r=>setTimeout(r,500));
  console.log('QA: keyboard [viewport,visual,focused,field inside visible area]',await run(`
    const el=document.querySelector('[data-testid="manual-name"]'),box=el.getBoundingClientRect();
    return [innerHeight,Math.round(visualViewport.height),document.activeElement===el,box.bottom<=visualViewport.height+visualViewport.offsetTop && box.top>=visualViewport.offsetTop];`));
  await run("document.activeElement.blur();window.qaEvents=[];document.addEventListener('visibilitychange',()=>window.qaEvents.push(document.visibilityState))");
  if(ui.suspend) {
    for(const command of ['lock','backgroundApp','tab']) {
      await run("window.qaEvents=[]");
      const ok=await ui.suspend(command);
      await new Promise(r=>setTimeout(r,600));
      await wait('manual-name');
      const events=await run("return window.qaEvents");
      assert.equal(await run(`return document.querySelector('[data-testid="manual-name"]').value`),'Prova Safari');
      console.log('QA:',command,ok,events);
      if(ok && events.includes('hidden') && events.at(-1)==='visible')console.log('PASS',command,'draft intact');
    }
  }
  await method('barcode');
  await wait('barcode-camera-start');
  await run(`localStorage.setItem('myrava.device.v1.guest:nc.customFoods',JSON.stringify([{id:'qa-test',name:'Myrava QA EAN',brand:'QA',barcode:'4006381333931',calories_per_100g:200,protein_per_100g:10,carbs_per_100g:22,fat_per_100g:8,serving_g:50}]))`);
  await click('barcode-camera-start');
  if(ui.permission) await ui.permission();
  for(let i=0;i<16;i++){
    await new Promise(r=>setTimeout(r,500));
    const state=await run(`const vid=document.querySelector('video'), err=document.querySelector('[data-testid="barcode-camera-error"]');
      if(vid?.srcObject)window.qaStream=vid.srcObject;
      return [vid?.videoWidth||0,vid?.videoHeight||0,!!vid?.srcObject?.active,err?.innerText?.slice(0,120)||''];`);
    if(i===0||i===15||state[2]||state[3])console.log('QA: camera',state);
    if(state[2]&&state[0]&&state[1])break;
    if(state[3])break;
  }
  assert.ok(await run("return !!window.qaStream?.active && document.querySelector('video').videoWidth>0"),'camera active');
  await click('barcode-camera-stop');
  await wait('barcode-camera-start');
  assert.ok(await run("return !window.qaStream.active && window.qaStream.getTracks().every(t=>t.readyState==='ended')"));
  console.log('PASS camera opened, frames, tracks stopped');

}
function selenium(driver) {
  const by = id => By.css('[data-testid="'+id+'"]');
  const visible = async id => driver.executeScript(`const el=document.querySelector('[data-testid="'+arguments[0]+'"]');return el && el.getClientRects().length ? el : false`,id);
  const wait = id => driver.wait(()=>visible(id),22000,'Not visible '+id);
  return {
    suspend: async command=>{
      try {
        if(command==='tab'){
          const h=await driver.getWindowHandle();
          await driver.switchTo().newWindow('tab');
          await driver.sleep(1350);
          await driver.close();
          await driver.switchTo().window(h);return true
        }
        await driver.executeScript('mobile: '+command,{seconds:3});return true}
      catch (e) {console.log('QA: unavailable',command,e.name);return false}
    },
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
        sessionName:'Isolated camera and lifecycle',local:true,localIdentifier,video:true,networkLogs:true,networkLogsOptions:{captureContent:false}}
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
