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
    if(/^\/step-(ready|overflow|resume|restored|timeout|profile|diary|hidden)$/.test(req.url)&&req.method==='POST'){
      console.log('QA:',req.url);
      if(!global.steps)global.steps=new Set();
      global.steps.add(req.url);
      res.writeHead(204);return res.end();
    }
    if(req.url==='/home-launch-test.js'){
      res.setHeader('Content-Type','text/javascript');return res.end(`
       if(navigator.standalone || matchMedia('(display-mode: standalone)').matches){
    const d = new Date(), day = [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
    localStorage.setItem('myrava.device.v1.guest:nc.profile',JSON.stringify({
      sex:'female', yearOfBirth:1990,dateOfBirth:'1990-01-01',heightCm:170,weightKg:65,initialWeightKg:65,
      goalWeightKg:65,activity:'moderate',diet:'balanced',language:'it',units:'metric',countryCode:'CH',createdAt:day,usageMode:'solo'}));
    localStorage.setItem('myrava.device.v1.guest:nc.foods',JSON.stringify([{id:'apple',name:'Mela test',grams:150,
      calories:80,protein:1,carbs:18,fat:0.5,date:day,createdAt:day,meal:'breakfast',status:'consumed'}]));

        const mark=name=>fetch('/step-'+name,{method:'POST'});
        const wait=ms=>new Promise(r=>setTimeout(r,ms));
        const target=id=>document.querySelector('[data-testid="'+id+'"]');
        const until=async id=>{
          for(let i=0;i<80;i++){
            if(target(id)?.getClientRects().length){
              await wait(450);
              if(document.documentElement.scrollWidth>1+innerWidth)throw Error('overflow');
              return target(id);
            }
            await wait(200);
          }
          throw Error('timeout');
        };
        (async()=>{
          await until('today-energy-value');
          await wait(650);
          const notice=target('local-data-notice');
          if(notice)Array.from(notice.querySelectorAll('*')).find(n=>n.innerText==='Ho capito')?.click();
          await wait(700);
          await mark('ready');
          (await until('today-week-'+day)).click();
          await until('diary-food-apple');
          await mark('diary');
          (await until('tab-profile')).click();
          await until('row-language');
          await mark('profile');
          let hidden=false;
          document.addEventListener('visibilitychange',async()=>{
            if(document.hidden){hidden=true;mark('hidden')}
            else if(hidden){
              await mark('resume');
              await until('row-language');
              (await until('tab-diary')).click();
              await until('diary-food-apple');
              await mark('restored');
            }
          });
        })().catch(e=>mark(e.message==='overflow'?'overflow':'timeout'));
       }`);
    }
    if(req.url==='/standalone-launched'||req.url==='/standalone-mounted'){
      if(req.method==='POST'){console.log('QA:',req.url);if(req.url==='/standalone-mounted')global.mounted=true}
      res.writeHead(204);return res.end();
    }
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
    if (file.endsWith('/index.html'))return res.end(fs.readFileSync(file,'utf8').replace('</head>','<script src="/home-launch-test.js"></script></head>'));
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
  await ui.device('home');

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
      const current=await call('context');
      assert.ok(typeof current==='string' && current!=='NATIVE_APP','Missing web context');
      const native=await call('context',{name:'NATIVE_APP'});
      console.log('QA: switch to native',typeof native==='number'?native:'requested');
      assert.equal(await call('context'),'NATIVE_APP');
      async function tap(labels,kind='XCUIElementTypeButton'){
        const value=(kind?'type == "'+kind+'" AND ':'')+'visible == 1 AND ('+labels.map(l=>'label == "'+l+'" OR name == "'+l+'"').join(' OR ')+')';
        for(let i=0;i<4;i++){
          const entries=await call('elements',{using:'-ios predicate string',value});
          if(Array.isArray(entries)&&entries.length===1){
            const target=entries[0].ELEMENT || entries[0]['element-6066-11e4-a52e-4f735466cecf'];
            if(!target)throw Error('No control');
            await call('element/'+encodeURIComponent(target)+'/click',{});
            await driver.sleep(1500);
            console.log('QA: tapped',labels[0]);return true;
          }
          await driver.sleep(650);
        }
        console.log('QA: missing',labels[0]);return false;
      }
      try{
        assert.ok(await tap(['Share','Condividi']),'Safari Share unavailable');
        const add=['Add to Home Screen','Aggiungi alla schermata Home','Aggiungi a Home'];
        if(!await tap(add,'')){
          const size=await call('window/rect');
          if(size.width && size.height){
            const x=Math.floor(size.width/2),y=Math.floor(size.height*.78),end=Math.floor(size.height*.29);
            await call('actions',{actions:[{type:'pointer',id:'finger1',parameters:{pointerType:'touch'},actions:[
              {type:'pointerMove',duration:0,x,y},{type:'pointerDown',button:0},{type:'pause',duration:200},
              {type:'pointerMove',duration:560,x,y:end},{type:'pointerUp',button:0}]}]});
            await driver.sleep(950);
          }
          assert.ok(await tap(add,''),'Add to Home Screen unavailable');
        }
        assert.ok(await tap(['Add','Aggiungi']),'No add button');
        await driver.sleep(2000);
        assert.ok(await tap(['Myrava','MYRAVA'],'XCUIElementTypeIcon'),'No Myrava icon');
        async function check(step){
          for(let i=0;i<35 && !global.steps?.has('/step-'+step);i++)await driver.sleep(1000);
          assert.ok(global.steps?.has('/step-'+step),'Missing '+step);
        }
        await check('profile');
        await driver.sleep(700);
        await call('appium/device/lock',{seconds:3});
        await check('restored');
        console.log('PASS standalone Home, Today, diary, profile, lock and return to diary');
      } finally {await call('context',{name:current}).catch(()=>{})}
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
        sessionName:'Standalone iOS navigation and lock',local:true,localIdentifier,video:true,networkLogs:true,networkLogsOptions:{captureContent:false}}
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
