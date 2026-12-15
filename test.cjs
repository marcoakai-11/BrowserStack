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
    for(const command of ['lock','backgroundApp']) {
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
  console.log('PASS EAN-13 from video matched product, camera off');
  await capture('barcode');

}
function selenium(driver) {
  const by = id => By.css('[data-testid="'+id+'"]');
  const visible = async id => driver.executeScript(`const el=document.querySelector('[data-testid="'+arguments[0]+'"]');return el && el.getClientRects().length ? el : false`,id);
  const wait = id => driver.wait(()=>visible(id),22000,'Not visible '+id);
  return {
    suspend: async command=>{
      try {await driver.executeScript('mobile: '+command,{seconds:3});return true}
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
  const form=new FormData();
  form.append('file',new Blob([Buffer.from('AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAyBbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAH0AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAC6x0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAH0AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAHgAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAB9AAAAEAAABAAAAAAskbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAABkABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAAKz21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAACo9zdGJsAAAAr3N0c2QAAAAAAAAAAQAAAJ9hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoAB4ABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANWF2Y0MBZAAe/+EAGGdkAB6s2UCgPaEAAAMAAQAAAwAyDxYtlgEABmjr48siwP34+AAAAAAUYnRydAAAAAAAACGxAAAAAAAAABhzdHRzAAAAAAAAAAEAAADIAAACAAAAABRzdHNzAAAAAAAAAAEAAAABAAAGSGN0dHMAAAAAAAAAxwAAAAEAAAQAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAIAAAAAAIAAAIAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAADIAAAAAQAAAzRzdHN6AAAAAAAAAAAAAADIAAAIFQAAAQQAAABJAAAALgAAACcAAAA1AAAAMgAAACYAAAAcAAAAHQAAACgAAAAcAAAAHAAAAB0AAAAoAAAAHAAAABwAAAAdAAAAKAAAABwAAAAcAAAAHQAAACgAAAAcAAAAHAAAAB0AAAAoAAAAHAAAABwAAAAdAAAAKAAAABwAAAAcAAAAHQAAACgAAAAcAAAAHAAAAB0AAAAoAAAAHAAAABwAAAAdAAAAKAAAABwAAAAcAAAAHQAAACgAAAAcAAAAHAAAAB0AAAAoAAAAHAAAABwAAAAdAAAAKAAAABwAAAAcAAAAHQAAACgAAAAcAAAAHAAAAB0AAAAoAAAAHAAAABwAAAAdAAAAKAAAABwAAAAcAAAAHQAAACgAAAAcAAAAHAAAAB0AAAAoAAAAHAAAABwAAAAdAAAAKAAAABwAAAAcAAAAHQAAACgAAAAcAAAAHAAAAB0AAAAoAAAAHAAAABwAAAAdAAAAKAAAABwAAAAcAAAAHQAAACgAAAAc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','base64')],{type:'video/mp4'}),'fixture.mp4');
  const upload=await fetch('https://api-cloud.browserstack.com/automate/upload-media',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(userName+':'+accessKey).toString('base64')},body:form});
  console.log('QA: synthetic video upload',upload.status);
  const media=upload.ok?(await upload.json()).media_url:null;
  if(media && !media.startsWith('media://'))throw Error('invalid media reference');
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
        sessionName:'Isolated camera and lifecycle',local:true,localIdentifier,...(media?{cameraInjection:true,cameraInjectionUrl:media}:{}),video:true,networkLogs:true,networkLogsOptions:{captureContent:false}}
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
