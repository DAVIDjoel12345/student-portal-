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
after(async()=>{await new Promise(resolve=>server.close(resolve));closeDb();});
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
