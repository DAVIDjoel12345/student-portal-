const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
process.env.NODE_ENV='test';
process.env.JWT_SECRET='test-only-secret-that-is-not-used-for-real-authentication';
process.env.DATABASE_PATH=':memory:';
process.env.CORS_ORIGIN='https://portal.example';
const app=require('../server');
const {run,get,closeDb}=require('../config/db');
const {runMigrations}=require('../scripts/migrate');
const {gradeForScore}=require('../routes/recordRoutes');
const {hashOtp}=require('../services/otp');
const jwt=require('jsonwebtoken');
const bcrypt=require('bcryptjs');
let server,base,admin,staff,student,other;
const token=(id,role,extra={})=>jwt.sign({id,role,version:0,...extra},process.env.JWT_SECRET,{expiresIn:'1h',issuer:'academic-record-portal',audience:'academic-record-portal-client'});
const request=async(path,auth,method='GET',body,step)=>{
 const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:`Bearer ${auth}`} : {}),...(step?{'X-Step-Up-Token':step}:{})},...(body?{body:JSON.stringify(body)}:{})});
 return {status:response.status,data:await response.json().catch(()=>null)};
};
before(async()=>{
 await runMigrations();await runMigrations();
 const password=await bcrypt.hash('Private-test-password!',4);
 for(const [id,role] of [[1,'admin'],[2,'staff'],[10,'student'],[11,'student']])await run('INSERT INTO users(id,login_id,email,password_hash,role,department) VALUES(?,?,?,?,?,?)',[id,`user${id}`,`u${id}@test.edu`,password,role,'Computer Science']);
 await run("INSERT INTO programmes(id,name,department_id) VALUES(1,'Computing',1)");
 await run("INSERT INTO students(id,user_id,student_id,first_name,last_name,department,program) VALUES(1,10,'S10','First','Student','Computer Science','Computing'),(2,11,'S11','Second','Student','Computer Science','Computing')");
 await run("INSERT INTO courses(id,course_code,course_name,credits,department,programme_id,level,semester_id) VALUES(1,'CS1','Computing',3,'Computer Science',1,100,1),(2,'CS2','Algorithms',2,'Computer Science',1,100,2)");
 admin=token(1,'admin');staff=token(2,'staff');student=token(10,'student');other=token(11,'student');
 server=app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});base=`http://127.0.0.1:${server.address().port}`;
});
after(async()=>{if(server?.listening)await new Promise(resolve=>server.close(resolve));await closeDb();});
test('health, JSON errors and CORS',async()=>{
 assert.equal((await request('/api/health')).data.database,'connected');
 assert.equal((await request('/api/missing')).status,404);
 const response=await fetch(base+'/api/admin/catalog',{method:'OPTIONS',headers:{Origin:'https://portal.example','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type,x-step-up-token'}});assert.equal(response.status,204);assert.match(response.headers.get('access-control-allow-headers'),/x-step-up-token/);
});
test('grade boundaries and invalid values',()=>{for(const [score,grade,point] of [[100,'A',5],[70,'A',5],[60,'B',4],[50,'C',3],[45,'D',2],[40,'E',1],[0,'F',0]])assert.deepEqual(gradeForScore(score),{grade,point});for(const score of [-1,101,50.5,'60',null])assert.throws(()=>gradeForScore(score));});
test('staff registration, grading, weighted GPA and student isolation',async()=>{
 const list=await request('/api/records/catalog',staff);assert.equal(list.status,200);assert.equal(list.data.students.length,2);
 assert.equal((await request('/api/records/stats',staff)).data.active_students,2);
 for(const [courseId,semesterId] of [[1,1],[2,2]])assert.equal((await request('/api/records/enrollments',staff,'POST',{studentId:1,courseId,sessionId:3,semesterId})).status,201);
 assert.equal((await request('/api/records/results',staff,'POST',{studentId:1,courseId:1,academicSession:'2025/2026',semester:'First Semester',score:70})).status,200);
 assert.equal((await request('/api/records/results',staff,'POST',{studentId:1,courseId:2,academicSession:'2025/2026',semester:'Second Semester',score:40})).status,200);
 const records=await request('/api/records',student);assert.equal(records.status,200);assert.equal(records.data[0].cumulative_gpa,3.4);assert.equal(records.data[0].gpa,1);assert.ok(Array.isArray(records.data[0].courses));
 assert.deepEqual((await request('/api/records',other)).data,[]);
 assert.equal((await request('/api/students/me/courses',student)).data.length,2);
 assert.equal((await request('/api/records/students/1',staff)).status,200);
 assert.equal((await request('/api/records',admin)).status,403);
 assert.equal((await request('/api/records/results',staff,'POST',{studentId:1,courseId:1,academicSession:'2025/2026',semester:'First Semester',score:20})).status,400);
});
test('admin changes use the current session and remain restricted to administrators',async()=>{
 const payload={firstName:'New',lastName:'Student',email:'new@test.edu',studentId:'S12',programmeId:1,year:1,password:'Another-private-password!'};
 assert.equal((await request('/api/students',student,'POST',payload)).status,403);
 assert.equal((await request('/api/students',null,'POST',payload)).status,401);
 const grant=token(1,'admin',{stepUp:true});
 assert.equal((await request('/api/students',admin,'POST',payload)).status,201);
 assert.ok(await get("SELECT id FROM students WHERE student_id='S12'"));
 assert.equal((await request('/api/auth/me',grant)).status,401);
 assert.equal((await request('/api/admin/users',admin)).data.users.length,5);
 assert.equal((await request('/api/admin/catalog/sessions/999/current',admin,'PATCH',{})).status,404);
});
test('OTP failure locks account and prevents code reuse',async()=>{
 await run('UPDATE users SET otp_hash=?,otp_expires_at=? WHERE id=11',[hashOtp('123456'),new Date(Date.now()+60000).toISOString()]);
 for(let n=0;n<3;n++)assert.equal((await request('/api/auth/verify-otp',null,'POST',{userId:11,otp:'000000'})).status,401);
 assert.ok((await get('SELECT locked_until FROM users WHERE id=11')).locked_until);
 assert.equal((await request('/api/auth/verify-otp',null,'POST',{userId:11,otp:'123456'})).status,401);
 await run('UPDATE users SET locked_until=NULL,otp_attempts=0 WHERE id=11');
 assert.equal((await request('/api/auth/verify-otp',null,'POST',{userId:11,otp:'123456'})).status,200);
 assert.equal((await request('/api/auth/verify-otp',null,'POST',{userId:11,otp:'123456'})).status,401);
});
test('password change and suspension revoke existing tokens',async()=>{
 assert.equal((await request('/api/students/me/password',student,'POST',{currentPassword:'Private-test-password!',newPassword:'New-private-password!'})).status,200);
 assert.equal((await request('/api/students/me',student)).status,401);
 await run("UPDATE users SET status='suspended' WHERE id=2");assert.equal((await request('/api/records/stats',staff)).status,401);
});

test('repeated admin changes need no password or OTP and audit history stays immutable',async()=>{
 for(const name of ['Engineering','Medicine']){
  assert.equal((await request('/api/admin/catalog/departments',admin,'POST',{name})).status,201);
 }
 assert.equal((await request('/api/admin/catalog/departments',other,'POST',{name:'Denied'})).status,403);
 assert.equal((await request('/api/admin/catalog/departments',null,'POST',{name:'Denied'})).status,401);
 await assert.rejects(run("UPDATE audit_logs SET action='changed'"),/append-only/);
 await assert.rejects(run('DELETE FROM audit_logs'),/append-only/);
});

test('catalogue validates types, duplicates and missing records',async()=>{
 for(const [path,body,status] of [
 ['/api/admin/users/11/status',{isActive:'false',reason:'Testing'},400],
 ['/api/admin/users/999/status',{isActive:false,reason:'Testing'},404],
 ['/api/admin/catalog/departments/999/status',{isActive:false},404],
 ['/api/admin/catalog/sessions/2/status',{isActive:'false'},400]
 ])assert.equal((await request(path,admin,'PATCH',body)).status,status);
 for(const [path,body,status] of [
 ['/api/admin/catalog/departments',{name:'Engineering'},409],
 ['/api/admin/catalog/sessions',{name:'2026/2028'},400],
 ['/api/admin/catalog/semesters',{name:'Duplicate',termOrder:1},409],
 ['/api/admin/users',{loginId:'unassigned',displayName:'Staff',email:'staff@test.edu',role:'staff',password:'Private-test-password!'},400]
 ])assert.equal((await request(path,admin,'POST',body)).status,status);
 assert.equal((await request('/api/admin/audit-logs?limit=-1',admin)).status,400);
});
test('registered course edits preserve historical GPA',async()=>{
 const payload={courseCode:'CS1',courseName:'Renamed Computing',credits:4,programmeId:1,level:100,semesterId:1,isActive:true};
 assert.equal((await request('/api/admin/catalog/courses/1',admin,'PATCH',payload)).status,409);
 assert.equal((await get('SELECT credits FROM courses WHERE id=1')).credits,3);
 payload.credits=3;
 assert.equal((await request('/api/admin/catalog/courses/1',admin,'PATCH',payload)).status,200);
 assert.equal((await request('/api/admin/catalog/courses/999',admin,'PATCH',payload)).status,404);
});
test('current session switches atomically and survives migrations',async()=>{
 for(const id of [1,2])assert.equal((await request(`/api/admin/catalog/sessions/${id}/current`,admin,'PATCH',{})).status,200);
 await runMigrations();
 assert.equal((await get('SELECT COUNT(*) AS count FROM academic_sessions WHERE is_current=1')).count,1);
 assert.equal((await get('SELECT id FROM academic_sessions WHERE is_current=1')).id,2);
 assert.equal((await request('/api/admin/catalog/sessions/2/status',admin,'PATCH',{isActive:false})).status,400);
});
test('student creation rolls back on profile failure',async()=>{
 await run("CREATE TRIGGER reject_test_student BEFORE INSERT ON students WHEN NEW.student_id='ROLLBACK' BEGIN SELECT RAISE(ABORT,'test failure'); END");
 const payload={firstName:'Rollback',lastName:'Student',email:'rollback@test.edu',studentId:'ROLLBACK',programmeId:1,year:1,password:'Private-test-password!'};
 assert.equal((await request('/api/students',admin,'POST',payload)).status,409);
 assert.equal(await get("SELECT id FROM users WHERE login_id='ROLLBACK'"),undefined);
 await run('DROP TRIGGER reject_test_student');
});
test('grade corrections are atomic, audited and scoped to department',async()=>{
 await run("UPDATE users SET status='active' WHERE id=2");
 const payload={studentId:1,courseId:1,academicSession:'2025/2026',semester:'First Semester',score:55,reason:'Corrected examination marking error'};
 assert.equal((await request('/api/records/results',staff,'POST',{...payload,score:'55'})).status,400);
 assert.equal((await request('/api/records/enrollment',staff,'POST',{studentId:2,courseId:1,academicSession:'invalid',semester:'First Semester'})).status,400);
 assert.equal((await request('/api/records/results',staff,'POST',payload)).status,200);
 const details=JSON.parse((await get("SELECT details FROM audit_logs WHERE action='GRADE_SUBMITTED' ORDER BY id DESC LIMIT 1")).details);
 assert.equal(details.before.score,70);assert.equal(details.after.score,55);assert.equal(details.reason,payload.reason);
 await run("CREATE TRIGGER reject_grade_audit BEFORE INSERT ON audit_logs WHEN NEW.action='GRADE_SUBMITTED' BEGIN SELECT RAISE(ABORT,'test failure'); END");
 assert.equal((await request('/api/records/results',staff,'POST',{...payload,score:56})).status,409);
 assert.equal((await get('SELECT score FROM enrollments WHERE student_id=1 AND course_id=1')).score,55);
 await run('DROP TRIGGER reject_grade_audit');
 await run("UPDATE users SET department='Mathematics' WHERE id=2");
 assert.equal((await request('/api/records/catalog',staff)).data.students.length,0);
 assert.equal((await request('/api/records/students/1',staff)).status,404);
 assert.equal((await request('/api/records/results',staff,'POST',payload)).status,404);
 await run("UPDATE users SET department='Computer Science' WHERE id=2");
});
test('custom term order and failed credits agree between results and summary',async()=>{
 await run("INSERT INTO semesters(id,name,term_order) VALUES(10,'Special Term',4)");
 await run("INSERT INTO courses(id,course_code,course_name,credits,department,programme_id,level,semester_id) VALUES(10,'CS10','Special',3,'Computer Science',1,100,10)");
 await run("INSERT INTO enrollments(student_id,course_id,academic_session,semester,status,score,grade,final_grade) VALUES(1,10,'2025/2026','Special Term','completed',0,'F',0)");
 const auth=token(10,'student',{version:1});
 const records=await request('/api/records',auth),summary=await request('/api/students/summary',auth);
 assert.equal(records.data[0].semester,'Special Term');assert.equal(records.data[0].credits_earned,0);
 assert.equal(summary.data.cgpa,records.data[0].cumulative_gpa);
});
test('production email failure clears undelivered code',async()=>{
 const previous=process.env.NODE_ENV,key=process.env.BREVO_API_KEY;
 process.env.NODE_ENV='production';delete process.env.BREVO_API_KEY;
 try{
 const response=await request('/api/auth/login',null,'POST',{loginId:'user1',password:'Private-test-password!'});
 assert.equal(response.status,503);assert.match(response.data.error,/verification code/);
 assert.equal((await get('SELECT otp_hash FROM users WHERE id=1')).otp_hash,null);
 }finally{process.env.NODE_ENV=previous;if(key)process.env.BREVO_API_KEY=key;}
});
test('concurrent verification consumes a code exactly once',async()=>{
 await run('UPDATE users SET otp_hash=?,otp_expires_at=?,otp_attempts=0,locked_until=NULL WHERE id=11',[hashOtp('654321'),new Date(Date.now()+60000).toISOString()]);
 const responses=await Promise.all([request('/api/auth/verify-otp',null,'POST',{userId:11,otp:'654321'}),request('/api/auth/verify-otp',null,'POST',{userId:11,otp:'654321'})]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,401]);
});

test('malformed JSON returns a readable error and audit timestamps identify UTC',async()=>{
 const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{broken'});
 assert.equal(response.status,400);assert.equal((await response.json()).error,'Invalid JSON request');
 const logs=await request('/api/admin/audit-logs',admin);
 assert.ok(logs.data.length);assert.match(logs.data[0].created_at,/Z$/);
});

test('Railway production startup migrates a persistent database and starts the IPv4 HTTP listener',async()=>{
 const {spawn}=require('node:child_process');
 const fs=require('node:fs');
 const directory=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'portal-startup-'));
 const databasePath=require('node:path').join(directory,'volume','portal.db');
 const child=spawn(process.execPath,[require('node:path').join(__dirname,'../server.js')],{env:{...process.env,NODE_ENV:'production',DATABASE_PATH:databasePath,PORT:'0',TRUST_PROXY:'true',ADMIN_LOGIN_ID:'startup-admin',ADMIN_EMAIL:'startup@example.test',ADMIN_PASSWORD:'Private-startup-password!',BREVO_API_KEY:'',BREVO_FROM_EMAIL:''},stdio:['ignore','pipe','pipe']});
 let startup='';child.stderr.on('data',chunk=>{startup+=chunk;});
 try{
  const port=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('Server startup timeout: '+startup)),10000);
   child.stdout.on('data',chunk=>{startup+=chunk;const match=/Server running on port (\d+)/.exec(startup);if(match){clearTimeout(timer);resolve(match[1]);}});
   child.once('error',error=>{clearTimeout(timer);reject(error);});
   child.once('exit',code=>{clearTimeout(timer);reject(Error('Server exited '+code+': '+startup));});
  });
  const response=await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(response.status,200);assert.equal((await response.json()).database,'connected');
  assert.match(startup,/migrations finished; opening HTTP listener on 0\.0\.0\.0/);
  assert.ok(fs.existsSync(databasePath));
  const login=await fetch(`http://127.0.0.1:${port}/api/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({loginId:'startup-admin',password:'Private-startup-password!'})});
  // Credentials were accepted; no real email is sent without test mail configuration.
  assert.equal(login.status,503);
  assert.match(startup,/Configured administrator account is ready/);
 }finally{if(child.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}fs.rmSync(directory,{recursive:true,force:true});}
});

test('Railway trust-proxy settings accept legacy booleans and bounded hop counts',()=>{
 const {parseTrustProxy}=require('../config/runtime');
 for(const value of [undefined,'','false','0'])assert.equal(parseTrustProxy(value),false);
 for(const value of ['true','1'])assert.equal(parseTrustProxy(value),1);
 assert.equal(parseTrustProxy('2'),2);
 for(const value of ['-1','1.5','invalid','Infinity',' '])assert.throws(()=>parseTrustProxy(value),/TRUST_PROXY/);
});

test('ports are validated as TCP numbers rather than socket paths',()=>{
 const {parsePort}=require('../config/runtime');
 assert.equal(parsePort(undefined),5000);
 assert.equal(parsePort('8080'),8080);
 assert.equal(parsePort('0'),0);
 for(const value of ['-1','65536','not-a-port','8080/socket','1.5'])assert.throws(()=>parsePort(value),/PORT/);
});

test('Railway config starts the HTTP server instead of the migration CLI',()=>{
 const config=require('../../railway.json');
 assert.equal(config.build.dockerfilePath,'backend/Dockerfile');
 assert.equal(config.deploy.startCommand,'node server.js');
 assert.deepEqual(config.deploy.preDeployCommand,[]);
 assert.equal(config.deploy.healthcheckPath,'/api/health');
});
