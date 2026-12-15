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
  await wait('manual-name');
  await run(`document.querySelector('[data-testid="manual-name"]').scrollIntoView({block:'center'})`);
  await new Promise(r=>setTimeout(r,600));
  await ui.device('keyboard');
  const metric=await run(`const el=document.querySelector('[data-testid="manual-name"]'),r=el.getBoundingClientRect();
    return [innerHeight, visualViewport.height,visualViewport.offsetTop,r.top,r.bottom,el.value.toLowerCase()==='qa',document.activeElement===el, r.top>=0 && r.bottom<=visualViewport.height];`);
  console.log("QA: after keyboard",JSON.stringify(metric));
  assert.equal(metric[5],true,'typing');
  assert.equal(metric[6],true,'focus');
  assert.equal(metric[7],true,'field within visible area');
  console.log("PASS native keyboard, typed and field visible");
  await run('document.activeElement.blur()');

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
      assert.ok(typeof current==='string' && current!=='NATIVE_APP');
      await call('context',{name:'NATIVE_APP'});
      assert.equal(await call('context'),'NATIVE_APP');
      async function get(query){
        const items=await call('elements',{using:'-ios predicate string',value:query+' AND visible == 1'});
        console.log('QA: native',query,Array.isArray(items)?items.length:items);
        return Array.isArray(items)?items.map(e=>e.ELEMENT||e['element-6066-11e4-a52e-4f735466cecf']):[];
      }
      const tap=async el=>call('element/'+encodeURIComponent(el)+'/click',{});
      const rect=async el=>call('element/'+encodeURIComponent(el)+'/rect');
      try{
        const fields=await get('type == "XCUIElementTypeTextField"');
        const inputs=[];
        for(const f of fields){
          const r=await rect(f);
          console.log('QA: field bounds',r.x,r.y,r.width,r.height);
          if(r.y>85 && r.y<725)inputs.push({f,r});
        }
        inputs.sort((a,b)=>a.r.y-b.r.y);
        assert.ok(inputs.length,'No text inputs in web view');
        await tap(inputs[0].f);
        await driver.sleep(1200);
        const keyboards=await get('type == "XCUIElementTypeKeyboard"');
        console.log('QA: keyboard shown',await call('appium/device/is_keyboard_shown'));
        assert.ok(keyboards.length>0,'No iOS keyboard');
        const kb=await rect(keyboards[0]);
        const screen=async()=>Buffer.from(await call('screenshot'),'base64');
        const before=await screen();
        for(const key of ['q','a']){
          const keys=await get('type == "XCUIElementTypeKey" AND (label == "'+key+'" OR label == "'+key.toUpperCase()+'")');
          assert.equal(keys.length,1,'Keyboard letter unavailable');
          await tap(keys[0]);
        }
        await driver.sleep(650);
        const after=await rect(inputs[0].f);
        console.log('QA: input and keyboard',after.y,after.height,kb.y,kb.height);
        const ink=addedInk(before,await screen(),after);
        assert.ok(ink>=65,'Typed text not visible at iOS field location');
        assert.ok(after.y+after.height<=kb.y && after.y>=0,'Field covered');
      } finally {await call('context',{name:current})}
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
function gray(buf){
  const width=buf.readUInt32BE(16),height=buf.readUInt32BE(20),channels=buf[25]===6?4:3;
  assert.ok(buf[24]===8&&[2,6].includes(buf[25]));
  const chunks=[];
  for(let o=8;o<buf.length;){
    const len=buf.readUInt32BE(o);if(buf.toString('ascii',o+4,o+8)==='IDAT')chunks.push(buf.subarray(o+8,o+8+len));
    o+=len+12;
  }
  const raw=require('node:zlib').inflateSync(Buffer.concat(chunks));
  const row=width*channels, data=Buffer.alloc(row*height), out=Buffer.alloc(width*height);
  for(let y=0;y<height;y++){
    const mode=raw[(row+1)*y];
    for(let x=0;x<row;x++){
      const n=y*row+x,l=x>=channels?data[n-channels]:0,u=y?data[n-row]:0,lu=y&&x>=channels?data[n-row-channels]:0;
      const p=l+u-lu,a=Math.abs(p-l),b=Math.abs(p-u),c=Math.abs(p-lu);
      const base=mode===0?0:mode===1?l:mode===2?u:mode===3?Math.floor((l+u)/2):a<=b&&a<=c?l:b<=c?u:lu;
      data[n]=(raw[n+y+1]+base)&255;
      if(x%channels===1)out[y*width+Math.floor(x/channels)]=data[n];
    }
  }
  return {width,height,out};
}
function addedInk(before,after,field){
  const {width,height,out}=gray(before),next=gray(after),scale=width/390;
  assert.equal(next.width,width);assert.equal(next.height,height);
  let added=0;
  for(let y=Math.ceil((field.y+5)*scale);y<(field.y+field.height-5)*scale;y++)
    for(let x=Math.ceil((field.x+5)*scale);x<(field.x+75)*scale;x++){
      if(out[width*y+x]>165&&next.out[width*y+x]<130)added++;
    }
  console.log('QA: typed text dark pixels',added);
  return added;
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
        sessionName:'Native keyboard and field visibility',local:true,localIdentifier,video:true,networkLogs:true,networkLogsOptions:{captureContent:false}}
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
