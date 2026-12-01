import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { before, test } from 'node:test';
import { makeServices } from '../netlify/functions/api.mjs';
import { hashPassword } from '../netlify/lib/auth.mjs';
import { FixtureStore } from './fixture-store.mjs';

const origin = 'https://test.example';
const apiURL = origin + '/.netlify/functions/api';
const adminPassword = 'Test administrator password';
const legacyPassword = 'OldStudentPassword';
const parentPassword = 'Test linked parent password';
const student = { id: 5, student_name: 'Test Student A', parent_name: 'Test Parent', class_grade: 'Class 11', phone: '9999999999',
  course_selected: 'Class 11 Chemistry', preferred_batch: 'Evening batch', exam_id: 'Legacy-5', exam_pass: legacyPassword,
  exam_tag: 'JEE', status: 'Enrolled', created_at: '1/8/2025' };
const pdf = Buffer.from('%PDF-1.7\nSample file for server validation.\n%%EOF').toString('base64');
before(async () => {
  Object.assign(process.env, {
    APP_SECRET: randomBytes(32).toString('hex'),
    ADMIN_PASSWORD_HASH: await hashPassword(adminPassword),
    ADMIN_USERNAME: 'admin', SITE_URL: origin,
    GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-credential',
    GOOGLE_TOKEN_KEY: randomBytes(32).toString('hex'),
    GOOGLE_MEET_ENABLE_AUTORECORD: 'true',
    OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'test-model'
  });
});

const date = relativeMs => new Date(Date.now() + relativeMs).toISOString();

async function setup(fetcher) {
  const store = new FixtureStore();
  await store.setJSON('admissions', [student,{
    ...student,id:9,student_name:'Test Student B',exam_id:'Legacy-9',
    class_grade:'Class 12',preferred_batch:'Morning batch'
  }]);
  await store.setJSON('exams',{
    JEE: {id:'EX-JEE-legacy',tag:'JEE',title:'Legacy JEE',duration:45,correct:4,negative:1,key:['A','B','C'],pdfPages:1,hasPdf:true,active:true,showResults:true,
      questionMeta:[{topic:'Bonding',difficulty:'Core'},{topic:'Bonding',difficulty:'Core'},{topic:'Kinetics',difficulty:'Advanced'}]},
    NEET: {id:'EX-NEET-legacy',tag:'NEET',title:'Legacy NEET',duration:30,correct:4,negative:1,key:['A'],pdfPages:1,hasPdf:true,active:true,showResults:false}
  });
  await store.set('pdf:EX-JEE-legacy',pdf);
  await store.set('pdf:EX-NEET-legacy',pdf);
  const services = makeServices(store,fetcher);
  async function post(action, body = {}, {headers = {}, status = 200} = {}) {
    const response = await services.handle(new Request(apiURL,{
      method:'POST',headers:{'content-type':'application/json','x-nf-client-connection-ip':'1.2.3.4',...headers},
      body:JSON.stringify({action,...body})
    }));
    const json = await response.json();
    assert.equal(response.status,status,JSON.stringify(json));
    return { ...json, cookie:response.headers.get('set-cookie') };
  }
  const admin = async () => (await post('adminLogin',{username:'admin',password:adminPassword})).token;
  const login = async (id = 'legacy-5') => (await post('portalStudentLogin',{id,pw:legacyPassword})).token;
  return { store, services, post, admin, login };
}

test('legacy records and credentials survive inbox migration, concurrent submissions and hashing',async () => {
  const { store,post,admin,login } = await setup();
  await store.setJSON('inbox:old-one',{kind:'admissions',record:{student_name:'Queued record',status:'New',phone:'9000000000'}});
  const payload = {kind:'admissions',record:{student_name:'New test application',phone:'9000110000',class_grade:'Class 11',course_selected:'Class 11 Chemistry'}};
  const parallel = await Promise.all([post('form',payload),post('form',payload)]);
  assert.equal(parallel[0].id,parallel[1].id);
  const token = await admin();
  const first = await post('adminDirectory',{token,section:'admissions'});
  assert.equal(first.rows.length,4);
  assert.equal(first.rows.find(r => r.id === 5).parent_name,student.parent_name);
  assert.ok(first.rows.every(r => !('exam_pass' in r) && !('exam_pass_hash' in r)));
  assert.equal(await store.get('inbox:old-one'),null);
  const sidToken = await login();
  const rows = await store.get('admissions',{type:'json'});
  assert.equal(rows.find(r => r.id === 5).exam_pass,undefined);
  assert.ok(rows.find(r => r.id === 5).exam_pass_hash.startsWith('scrypt-v1:'));
  assert.equal((await post('dashboard',{token:sidToken})).profile.exam_id,'Legacy-5');
  await login();
  await post('updateAdmission',{token,id:5,fields:{exam_id:'Changed-ID'}},{status:400});
  await post('updateAdmission',{token,id:5,fields:{status:'Approved',batch:'Evening batch',remarks:'Reviewed'}});
  const next = (await post('adminDirectory',{token,section:'admissions'})).rows.find(r => r.id === 5);
  assert.equal(next.status,'Approved');
  assert.equal(next.history.length,1);
  assert.equal(next.phone,student.phone);
});

test('student and parent see only authorized records; class join enforces assignment and time', async () => {
  const { post,admin,login } = await setup();
  const adminToken = await admin();
  const token = await login();
  await post('adminDirectory',{token,section:'admissions'},{status:401});
  const room = {title:'Thermodynamics',teacher:'Sample teacher',topic:'Thermodynamics',description:'Class exercise',
    meet:'https://meet.google.com/abc-defg-hij',grade:'Class 11',published:true};
  const now = (await post('adminWrite',{token:adminToken,section:'live',record:{...room,startAt:date(-2000),endAt:date(900000)}})).row;
  const future = (await post('adminWrite',{token:adminToken,section:'live',record:{...room,startAt:date(20000),endAt:date(900000)}})).row;
  await post('adminWrite',{token:adminToken,section:'live',record:{...room,meet:'https://meet.google.com.example.org/abc-defg-hij',startAt:date(-2000),endAt:date(900000)}},{status:400});
  const dashboard = await post('dashboard',{token});
  assert.equal(dashboard.live.length,2);
  assert.ok(!dashboard.live[0].meet);
  assert.equal((await post('joinClass',{token,id:now.id})).url,room.meet);
  await post('joinClass',{token,id:future.id},{status:403});
  const other = await login('Legacy-9');
  await post('joinClass',{token:other,id:now.id},{status:404});
  await post('adminWrite',{token:adminToken,section:'people',record:{id:'guardian-five',password:parentPassword,studentIds:['Legacy-5']}});
  const parent = (await post('parentLogin',{id:'guardian-five',pw:parentPassword})).token;
  assert.equal((await post('dashboard',{token:parent})).profile.exam_id,'Legacy-5');
  await post('dashboard',{token:parent,sid:'Legacy-9'},{status:403});
  await post('joinClass',{token:parent,id:now.id},{status:401});
  await post('dashboard',{token, sid:'Legacy-9'},{status:403});
});

test('persistent PDFs, archive, exam drafts, marking and retry-safe results', async () => {
  const { services,store,post,admin } = await setup();
  const token = await admin();
  assert.equal((await post('adminGetPdf',{token,id:'EX-JEE-legacy'})).b64,pdf);
  await post('adminPutPdf',{token,id:'EX-JEE-legacy',b64:Buffer.from('plain text').toString('base64')},{status:400});
  const login = await post('studentLogin',{id:'Legacy-5',pw:legacyPassword});
  assert.equal(login.status,'ready');
  assert.ok(!login.meta.key);
  await post('studentPdf',{token:login.token},{status:403});
  const attempt = await post('studentStart',{token:login.token,snap:'4|1|45|3'});
  const revision = Date.now();
  await post('studentSave',{token:login.token,attempt:attempt.attempt,ans:{0:0,1:2},marks:[2],revision});
  await post('studentSave',{token:login.token,attempt:attempt.attempt,ans:{0:2},revision:revision-1});
  const resumed = await post('studentLogin',{id:'Legacy-5',pw:legacyPassword});
  assert.deepEqual(resumed.ans,{0:0,1:2});
  assert.deepEqual(resumed.marks,[2]);
  assert.equal((await post('studentPdf',{token:login.token})).b64,pdf);
  const responses = await Promise.all([
    post('studentSubmit',{token:login.token,attempt:attempt.attempt,ans:{0:0,1:2},revision}),
    post('studentSubmit',{token:login.token,attempt:attempt.attempt,ans:{0:0,1:2},revision})
  ]);
  const r = responses[0].result;
  assert.deepEqual(r,responses[1].result);
  assert.equal(r.score,3);
  assert.equal(r.accuracy,50);
  assert.deepEqual(r.topics.Bonding,{correct:1,wrong:1,blank:0});
  assert.equal((await post('publicInfo')).results.JEE.results[0].name,'Anonymous');
  await post('studentStart',{token:login.token},{status:409});
  const latest = await post('examSave',{token,tag:'JEE',expectedId:'EX-JEE-legacy',exam:{id:'EX-JEE-next',title:'Next JEE',duration:45,correct:4,negative:1,key:[],active:false}});
  assert.equal(latest.exam.revision,1);
  assert.equal((await post('examAdminData',{token})).archive[0].id,'EX-JEE-legacy');
  assert.equal((await post('adminGetPdf',{token,id:'EX-JEE-legacy'})).name,'question-paper.pdf');
  await post('examSave',{token,tag:'JEE',expectedId:'EX-JEE-legacy',exam:latest.exam},{status:409});
  const sess = await store.get('sess:Legacy-5',{type:'json'});
  assert.equal(sess.result.id,r.id);
  await services.scheduled();
});

test('exam monitoring can submit an attempt, and administration uses scoped accounts', async () => {
  const {post,admin,login} = await setup();
  const token = await admin();
  const data = await post('examAdminData',{token});
  await post('examSave',{token,tag:'JEE',expectedId:data.exams.JEE.id,exam:{...data.exams.JEE,policy:{threshold:1,action:'submit'}}});
  const s = await login();
  const a = await post('studentStart',{token:s});
  await post('studentSave',{token:s,attempt:a.attempt,ans:{0:0},revision:Date.now()});
  const e = await post('examActivity',{token:s,attempt:a.attempt,kind:'hidden'});
  assert.equal(e.result.score,4);
  assert.equal(e.result.auto,true);
  assert.equal((await post('examViolations',{token,examId:data.exams.JEE.id})).events[0].kind,'hidden');
  await post('adminWrite',{token,section:'settings',record:{id:'teacher',password:parentPassword,permissions:['classes']}});
  const limited = (await post('adminLogin',{username:'teacher',password:parentPassword})).token;
  await post('adminDirectory',{token:limited,section:'live'});
  await post('examAdminData',{token:limited},{status:403});
  await post('adminDirectory',{token:limited,section:'admissions'},{status:403});
});

test('bookings, attendance, content, quiz and AI round trips', async () => {
  const {store,post,admin,login} = await setup(async url => {
    assert.match(String(url),/^https:\/\/api\.openai\.com\//);
    return Response.json({output:[{content:[{text:'Sample integration response'}]}]});
  });
  const token = await admin();
  const s = await login();
  const demo = {kind:'demos', record:{name:'Test Demo',phone:'9000000001',class_grade:'Class 11',course_selected:'Class 11 Chemistry',preferred_at:date(90000)}};
  await post('form',demo);
  assert.equal((await post('adminDirectory',{token,section:'demos'})).rows[0].name,'Test Demo');
  await post('adminWrite',{token,section:'attendance',record:{sid:'Legacy-5',day:'2026-11-10',topic:'Bonding',status:'Present'}});
  await post('adminWrite',{token,section:'content',record:{contentType:'testimonial',person:'Test name',title:'A message',body:'Sample text',published:true}},{status:400});
  await post('adminWrite',{token,section:'content',record:{contentType:'achievement',title:'Approved achievement',body:'Sample text',published:true}});
  assert.equal((await post('publicContent')).rows[0].title,'Approved achievement');
  const quiz = (await post('adminWrite',{token,section:'quizzes',record:{title:'Test quiz',startAt:date(-5000),endAt:date(600000),published:true,minutes:5,grade:'Class 11',
    questions:[{text:'Which number is one?',options:['0','1','2','3'],answer:1,topic:'Fixture'}]}})).row;
  const test = await post('quizStart',{token:s,id:quiz.id});
  assert.ok(!Object.hasOwn(test.questions[0],'answer'));
  await post('quizLeaderboard',{token:s,id:quiz.id},{status:403});
  await post('quizSave',{token:s,id:quiz.id,answers:{0:1},revision:Date.now()});
  assert.equal((await post('quizSubmit',{token:s,id:quiz.id,answers:{0:1},revision:Date.now()})).result.correct,1);
  const qkey = 'dcc2:quizzes:' + quiz.id;
  await store.setJSON(qkey,{...quiz,endAt:date(-1000)});
  assert.equal((await post('quizLeaderboard',{token:s,id:quiz.id})).rows[0].name,'You');
  const dash = await post('dashboard',{token:s});
  assert.equal(dash.attendance[0].status,'Present');
  assert.equal(dash.quizzes[0].result.correct,1);
  assert.equal((await post('assistant',{token:s,question:'Explain chemical equilibrium.'})).answer,'Sample integration response');
});

test('OAuth state and recording authorization protect private playback and charge a view once', async () => {
  const {store,services,post,admin,login} = await setup(async (input,options) => {
    const url = new URL(input);
    if (url.hostname === 'oauth2.googleapis.com') {
      assert.ok(options.body instanceof URLSearchParams);
      return Response.json({refresh_token:'mock-refresh-private',access_token:'mock-access',expires_in:3600,
        scope:'https://www.googleapis.com/auth/meetings.space.settings'});
    }
    if (url.hostname === 'openidconnect.googleapis.com') return Response.json({email:'fixture@example.com'});
    if (url.hostname === 'meet.googleapis.com' && url.pathname.includes('/spaces/')) {
      return Response.json({name:'spaces/space1',config:{artifactConfig:{recordingConfig:{autoRecordingGeneration:'ON'}}}});
    }
    if (url.hostname === 'meet.googleapis.com' && url.pathname.endsWith('/recordings')) return Response.json({recordings:[]});
    if (url.hostname === 'meet.googleapis.com' && url.pathname.endsWith('/conferenceRecords')) return Response.json({conferenceRecords:[]});
    if (url.pathname.endsWith('/permissions')) return Response.json({permissions:[{role:'owner',type:'user'}]});
    if (url.searchParams.get('alt') === 'media') return new Response(Uint8Array.from([1,2]),{status:206,headers:{'content-range':'bytes 0-1/2','content-length':'2'}});
    return Response.json({id:'fixturefile',name:'Private class',mimeType:'video/mp4',ownedByMe:true,capabilities:{canDownload:true},size:'2'});
  });
  const token = await admin();
  const google = await post('googleConnect',{token});
  const state = new URL(google.url).searchParams.get('state');
  const callback = await services.handle(new Request(apiURL + '?google=callback&code=sample&state=' + state,{headers:{cookie:google.cookie.split(';')[0]}}));
  assert.equal(callback.status,303);
  assert.match(callback.headers.get('location'),/google=connected/);
  const linked = await store.get('integration:google:v1',{type:'json'});
  assert.ok(!JSON.stringify(linked).includes('mock-refresh-private'));
  const live = (await post('adminWrite',{token,section:'live',record:{title:'Test Class',teacher:'Sample teacher',meet:'https://meet.google.com/abc-defg-hij',startAt:date(-90000),endAt:date(-1000),published:true}})).row;
  assert.equal((await post('driveSettings',{token,id:live.id,enable:true})).state,'on');
  assert.equal((await post('syncRecordings',{token,id:live.id})).count,0);
  const recording = (await post('saveRecording',{token,record:{classId:live.id,fileId:'fixturefile'}})).row;
  await post('recordingGrant',{token,id:recording.id,studentIds:['Legacy-5'],active:true,limit:1});
  const s = await login();
  const other = await login('Legacy-9');
  await post('recordingPrepare',{token:other,id:recording.id},{status:403});
  const studentDashboard = await post('dashboard',{token:s});
  assert.equal(studentDashboard.recordings[0].remaining,1);
  assert.ok(!studentDashboard.recordings[0].fileId);
  const play = await post('recordingPrepare',{token:s,id:recording.id});
  let response = await services.handle(new Request(origin + play.url,{headers:{range:'bytes=0-1'}}));
  assert.equal(response.status,401);
  const headers = {range:'bytes=0-1',cookie:play.cookie.split(';')[0]};
  const concurrent = await Promise.all([
    services.handle(new Request(origin + play.url,{headers})),
    services.handle(new Request(origin + play.url,{headers}))
  ]);
  assert.ok(concurrent.every(r => r.status === 206));
  const grants = await post('recordingGrants',{token,id:recording.id});
  assert.equal(grants.rows[0].used,1);
  assert.equal(grants.rows[0].sessions.length,1);
  await post('recordingGrant',{token,id:recording.id,studentIds:['Legacy-5'],active:false});
  response = await services.handle(new Request(origin + play.url,{headers}));
  assert.equal(response.status,403);
});
