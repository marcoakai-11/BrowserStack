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
  // Two fictitious identities, local-only fixture service. No external API or auth.
  const store=new Map(), data=JSON.parse(fs.readFileSync(files.get('/demo.json'),'utf8'));
  const iso=new Date().toISOString().slice(0,10);
  const persons=['owner','partner'];
  const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
  const ref=role=>'capture-'+role;
  const id=role=>'TEST-'+role;
  const owner=role=>sha('myrava-backup-v1:'+id(role));
  function bootstrap(role){
    const issuer='https://auth.example.invalid',sub=id(role), prefix='myrava.device.v1.'+sha(issuer+'\n'+sub)+':';
    const seed={
      'nc.profile':{sex:'female', yearOfBirth:1990,dateOfBirth:'1990-01-01',heightCm:170,weightKg:65,initialWeightKg:65,goalWeightKg:65,activity:'moderate',diet:'balanced',language:'it',units:'metric',countryCode:'CH',createdAt:iso,usageMode:'partner'},
      'nc.foods':[], 'nc.personalPlanCalendar.v1':{},'nc.measures':[],
      ['myrava.backup-setup-deferred.v1.'+owner(role)]:1
    };
    const values=Object.fromEntries(Object.entries(seed).map(([k,v])=>[prefix+k,JSON.stringify(v)]));
    values[prefix+'nc.householdDiaryDevice.v1']='hh_'+'c'.repeat(32)+':'+ref(role);
    values[prefix+'myrava.local-data-notice.v1']='seen';
    values['myrava.auth.session.v1']=JSON.stringify({accessToken:'fixture.'+Buffer.from(JSON.stringify({iss:issuer+'/',sub})).toString('base64url')+'.sig',expiresAt:Date.now()+3600000,tokenEndpoint:issuer+'/oauth/token',clientId:'ci-public-client'});
    return values;
  }
  function mock(url,req,res,role,body){
    const route=url.pathname.slice(('/test/'+role).length);
    const send=(o,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(o))};
    const generated_at=iso+'T12:00:00Z';
    const members=persons.map(r=>({member_id:ref(r),role:r,joined_at:generated_at,display_name:r==='owner'?'Alex':'Robin',is_current_user:r===role,share_nutrition_profile:true,share_diary:true,share_planned:true}));
    if(route==='/seed')return send(bootstrap(role));
    if(route==='/api/account/identity')return send({id:id(role),owner:false,trial_codes:true});
    if(route==='/api/account/health-consent')return send({consent:{id:'a'.repeat(32),version:'2026-11-19.v1',accepted_at:generated_at},revision:1});
    if(route==='/api/backup')return send({account_id:owner(role),revision:null,updated_at:null,backup:null});
    if(route==='/api/billing/status'||route==='/api/beta-access/status')return send({active:true,enabled:false,operator:false,source:'stripe'});
    if(route==='/api/household'||route==='/api/household/me/profile')return send({household_id:'hh_'+'c'.repeat(32),role,consent_version:'2026-09-01',members});
    if(route==='/api/household/plans'){
      const plan=structuredClone(data);
      const names=role==='owner'?{owner:'Alex',partner:'Robin'}:{owner:'Robin',partner:'Alex'};
      if(role==='partner')for(const p of [...plan.recipes.flatMap(r=>r.portions),...plan.member_totals])p.member_id=p.member_id==='owner'?'partner':'owner';
      return send({plans:url.searchParams.get('from')<=iso&&iso<=url.searchParams.get('to')?[{plan_date:iso,generated_at,member_names:names,plan}]:[]});
    }
    if(route==='/api/household/diary')return send({members:persons.map(r=>({member_id:ref(r),sharing:true,days:[...store.values()].filter(d=>d.r===r&&d.date>=url.searchParams.get('from')&&d.date<=url.searchParams.get('to')).map(({r,...x})=>x)}))});
    if(route.startsWith('/api/household/me/diary/')&&req.method==='PUT'){
      const date=route.split('/').pop(),key=role+date;
      const {items,includes_planned,excluded_family_ids,expected_revision}=JSON.parse(body);
      if((store.get(key)?.revision??null)!==(expected_revision??null))return send({},409);
      const revision=randomUUID(),updated_at=new Date().toISOString();
      store.set(key,{r:role,date,items,includes_planned,excluded_family_ids,revision,updated_at});
      if(date===iso)console.log('QA: synthetic sync',role,items.find(i=>i.meal==='lunch')?.grams);
      return send({revision,updated_at});
    }
    if(route.endsWith('/adapt/context'))return send({detail:{code:'FEATURE_UNAVAILABLE'}},503);
    return send({active:false,enabled:false});
  }
  function redirectMock(){
    const caller=window.fetch.bind(window);
    window.fetch=(resource,options)=>{
      const addr=new URL(resource.url||resource,location.href);
      if(addr.origin==='https://api.example.invalid'){
        const via='/test/'+sessionStorage.getItem('demo-role')+addr.pathname+addr.search;
        return caller(via,{method:options?.method||'GET',body:options?.body,signal:options?.signal});
      }
      if(addr.origin!==location.origin)throw Error('Only local fixture');
      return caller(resource,options);
    };
  }
  const policy="default-src 'self'; script-src 'self'; connect-src 'self' blob:; img-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline';object-src 'none'";
  const types = {'.js':'text/javascript','.css':'text/css','.ttf':'font/ttf','.woff2':'font/woff2',
    '.html':'text/html','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml'};
  return createServer(tls, (req,res) => {
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('Cache-Control','no-store');
    const url = new URL(req.url, origin);
    if(url.pathname==='/test-adapter.js'){
      res.setHeader('Content-Type','text/javascript');
      return res.end('('+redirectMock.toString()+')()');
    }
    if(url.pathname.startsWith('/test/')){
      const role=url.pathname.split('/')[2];
      if(!persons.includes(role)){res.writeHead(404);return res.end()}
      let body='';req.on('data',chunk=>body+=chunk);
      req.on('end',()=>mock(url,req,res,role,body));
      return;
    }
    if (url.pathname === '/qa-start') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><title>MYRAVA QA</title>Fixture');
    }
    const file = files.get(decodeURI(url.pathname)) || (req.headers.accept?.includes('text/html') ? files.get('/index.html') : null);
    if (!file) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    if (file.endsWith('/index.html'))return res.end(fs.readFileSync(file,'utf8').replace('</head>','<script src="/test-adapter.js"></script></head>'));
    if (file.endsWith('.js') && req.headers['accept-encoding']?.includes('gzip')) {
      res.setHeader('Content-Encoding','gzip');
      fs.createReadStream(file).pipe(require('node:zlib').createGzip()).pipe(res);
    } else fs.createReadStream(file).pipe(res);
  });
}

// Runs only against the isolated, unconfigured preview. No real account or remote API.
async function exercise(ui,url,role){
 const {goto,run,wait,click}=ui;
 await goto(url+'/qa-start');
 assert.ok(await run("return document.title==='MYRAVA QA'"));
 await run("window.seeded=false;fetch('/test/"+role+"/seed').then(r=>r.json()).then(seed=>{sessionStorage.setItem('demo-role','"+role+"');for (const k of Object.keys(seed))localStorage.setItem(k,seed[k]);window.seeded=true});return true");
 for(let i=0;i<28 && !await run('return window.seeded');i++)await new Promise(r=>setTimeout(r,350));
 assert.ok(await run('return window.seeded'));
 await goto(url+'/diary');
 const after=ms=>new Promise(r=>setTimeout(r,ms));
 await wait('couple-meal-lunch');
 await after(2300);
 if(role==='owner'){
   const id=await run(`return document.querySelector('[data-testid="couple-meal-lunch"] [data-testid^="diary-food-"]').dataset.testid`);
   await click(id);
   await click('couple-own-edit');
   await wait('meal-editor-grams');
   await run(`const el=document.querySelector('[data-testid="meal-editor-grams"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'207');el.dispatchEvent(new Event('input',{bubbles:true}));el.blur()`);
   await after(500);
   await click('meal-editor-save');
   await after(3600);
   if(await run(`return !!document.querySelector('[data-testid="diary-review-keep"]')`))await click('diary-review-keep');
 }
 await click('tab-family');
 await wait('couple-menu-lunch');
 async function verify(){
   let txt='';
   for(let i=0;i<12;i++){
    await after(650);
    txt=await run(`return document.querySelector('[data-testid="couple-menu-lunch"]')?.innerText||''`);
    if(txt.includes('207 g')&&(role==='owner'||txt.includes('261.8 g')||txt.includes('261,8 g')))break;
   }
   console.log('QA: lunch',role,JSON.stringify(txt.slice(0,155)));
   assert.ok(txt.split('\n').some(l=>l.includes(role==='owner'?'Tu':'Alex')&&l.includes('207 g')),'changed portion');
   if(role==='partner')assert.ok(txt.split('\n').some(l=>l.includes('Tu')&&/261[.,]8 g/.test(l)),'partner portion changed');
   assert.ok(await run("return document.documentElement.scrollWidth<=innerWidth+1"));
 }
 await verify();
 if(role==='partner'){
   await run('window.location.reload();return true');await after(2400);
   await wait('couple-menu-lunch');
   await verify();
 }
 console.log('PASS',role,'Couple reflects new portion with local relay');
}
function selenium(driver) {
  const by = id => By.css('[data-testid="'+id+'"]');
  const visible = async id => driver.executeScript(`const el=document.querySelector('[data-testid="'+arguments[0]+'"]');return el && el.getClientRects().length ? el : false`,id);
  const wait = id => driver.wait(()=>visible(id),22000,'Not visible '+id);
  return {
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
    for(const [device,role] of [['iPhone 14','owner'],['iPhone 16 Pro','partner']]){
    driver = await new Builder().usingServer('https://hub-cloud.browserstack.com/wd/hub').withCapabilities({
      browserName:android?'Chrome':'Safari',acceptInsecureCerts:true,
      'bstack:options':{userName,accessKey,deviceName:device,osVersion:process.argv[4],realMobile:'true',
        projectName:'Myrava QA',buildName:'iosfix1-'+process.env.GITHUB_RUN_ID,
        sessionName:'Two-device diary with local mock API',local:true,localIdentifier,video:true,networkLogs:true,networkLogsOptions:{captureContent:false}}
    }).build();
    const caps = await driver.getCapabilities();
    const browser = caps.get('browserName'), platform = caps.get('platformName');
    console.log('Session',browser,platform,device,await driver.executeScript('return navigator.userAgent.match(/OS [0-9_]+/)?.[0]'));
    assert.match(browser,android?/chrome/i:/safari/i);
    assert.ok(await driver.executeScript("return navigator.userAgent.includes(arguments[0])",android?'Android':'iPhone'));
    await exercise(selenium(driver),origin,role);
    await driver.executeScript('browserstack_executor: '+JSON.stringify({action:'setSessionStatus',arguments:{status:'passed',reason:'Navigation checks passed'}}));
    await driver.quit();driver=undefined;
    }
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
