const express = require('express');
const bcrypt = require('bcryptjs');
const { get, run, all, transaction } = require('../config/db');
const { authenticateToken, requireRole } = require('../middleware/auth');
const { route, fail, positiveId, text, passwordValid, audit } = require('../services/http');
const { loadRecords } = require('../services/academic');
const router = express.Router();
router.use(authenticateToken);
router.post('/',requireRole('admin'),route(async(req,res) => {
  const b=req.body;
  if(![b.firstName,b.lastName,b.studentId].every(value=>text(value,100))||!text(b.email,254)||!/^\S+@\S+\.\S+$/.test(b.email.trim())||!passwordValid(b.password)||!Number.isInteger(b.year)||b.year<1||b.year>8||!positiveId(b.programmeId)) throw fail(400,'Invalid student details');
  const hash=await bcrypt.hash(b.password,12);
  const id=await transaction(async () => {
    const programme=await get('SELECT p.name,d.name AS department FROM programmes p JOIN departments d ON d.id=p.department_id WHERE p.id=? AND p.is_active=1 AND d.is_active=1',[b.programmeId]);
    if(!programme) throw fail(400,'Select an active programme');
    if(await get('SELECT id FROM users WHERE login_id=? OR lower(email)=lower(?)',[b.studentId.trim(),b.email.trim()])) throw fail(409,'Login ID or email already exists');
    const user=await run("INSERT INTO users(login_id,email,password_hash,role,display_name,program,department,year) VALUES(?,?,?,'student',?,?,?,?)",[b.studentId.trim(),b.email.trim(),hash,`${b.firstName.trim()} ${b.lastName.trim()}`,programme.name,programme.department,b.year]);
    const student=await run('INSERT INTO students(user_id,student_id,first_name,last_name,program,department,year) VALUES(?,?,?,?,?,?,?)',[user.lastID,b.studentId.trim(),b.firstName.trim(),b.lastName.trim(),programme.name,programme.department,b.year]);
    await audit(req,'STUDENT_CREATED','student',student.lastID,{userId:user.lastID});
    return student.lastID;
  });
  res.status(201).json({id,message:'Student created'});
}));
router.use(requireRole('student'));
router.get('/me',route(async(req,res) => {
  const row=await get('SELECT s.*,u.email,u.phone FROM students s JOIN users u ON u.id=s.user_id WHERE u.id=?',[req.user.id]);
  if(!row) throw fail(404,'Student profile not found');
  res.json(row);
}));
router.get('/me/courses',route(async(req,res) => res.json(await all('SELECT e.*,e.id AS enrollment_id,c.course_code,c.course_name,c.credits,c.level,COALESCE(d.name,c.department) AS department,p.name AS programme FROM enrollments e JOIN courses c ON c.id=e.course_id JOIN students s ON s.id=e.student_id LEFT JOIN programmes p ON p.id=c.programme_id LEFT JOIN departments d ON d.id=p.department_id WHERE s.user_id=? ORDER BY e.academic_session DESC,COALESCE((SELECT term_order FROM semesters WHERE name=e.semester),4) DESC,c.course_code',[req.user.id]))));
router.get('/summary',route(async(req,res) => {
  const semesters=await loadRecords('s.user_id=?',[req.user.id]);
  const pending=await get("SELECT COUNT(*) AS count FROM enrollments e JOIN students s ON s.id=e.student_id WHERE s.user_id=? AND e.status='enrolled'",[req.user.id]);
  res.json({courses_in_progress:pending.count,semesters,cgpa:semesters[0]?.cumulative_gpa??0});
}));
router.get('/activity',route(async(req,res) => res.json(await all('SELECT * FROM audit_logs WHERE user_id=? ORDER BY id DESC LIMIT 50',[req.user.id]))));
router.patch('/me/phone',route(async(req,res) => {
  if(typeof req.body.phone!=='string'||!/^\+?\d{7,15}$/.test(req.body.phone)) throw fail(400,'Invalid phone number');
  await transaction(async () => {
    await run('UPDATE users SET phone=? WHERE id=?',[req.body.phone,req.user.id]);
    await audit(req,'PHONE_UPDATED','user',req.user.id);
  });
  res.json({message:'Phone updated'});
}));
router.post('/me/password',route(async(req,res) => {
  const {currentPassword,newPassword}=req.body;
  if(typeof currentPassword!=='string'||!passwordValid(newPassword)) throw fail(400,'New password must be at least 12 characters and at most 72 bytes');
  const user=await get('SELECT password_hash FROM users WHERE id=?',[req.user.id]);
  if(!await bcrypt.compare(currentPassword,user.password_hash)) throw fail(401,'Current password is incorrect');
  const hash=await bcrypt.hash(newPassword,12);
  await transaction(async () => {
    const changed=await run('UPDATE users SET password_hash=?,token_version=token_version+1,otp_hash=NULL,otp_expires_at=NULL WHERE id=? AND password_hash=?',[hash,req.user.id,user.password_hash]);
    if(!changed.changes) throw fail(409,'Password changed concurrently. Sign in again.');
    await audit(req,'PASSWORD_CHANGED','user',req.user.id);
  });
  res.json({message:'Password changed. Sign in again.'});
}));
module.exports=router;
