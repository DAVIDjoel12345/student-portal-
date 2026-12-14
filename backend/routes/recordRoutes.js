const express = require('express');
const { get, run, all, transaction } = require('../config/db');
const { authenticateToken, requireRole } = require('../middleware/auth');
const { route, fail, positiveId, text, audit } = require('../services/http');
const { gradeForScore, recordsQuery, loadRecords } = require('../services/academic');
const router = express.Router();
router.use(authenticateToken);
const departmentFor = async userId => (await get("SELECT department FROM users WHERE id=? AND role='staff'",[userId]))?.department || null;
const scopedStudent = async(req,id) => {
  if(!positiveId(id)) throw fail(400,'Invalid student ID');
  const department=await departmentFor(req.user.id);
  const student=await get('SELECT s.*,u.email FROM students s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.department=?',[id,department]);
  if(!student) throw fail(404,'Student not found in your department');
  return student;
};
router.get('/',route(async(req,res) => {
  if(req.user.role==='admin') throw fail(403,'Insufficient permissions');
  const staff=req.user.role==='staff';
  res.json(await loadRecords(staff?'s.department=?':'s.user_id=?',[staff?await departmentFor(req.user.id):req.user.id]));
}));
router.use(requireRole('staff'));
router.get('/catalog',route(async(req,res) => {
  const q=`%${String(req.query.q||'')}%`;
  res.json({students:await all("SELECT s.*,u.email,(SELECT COUNT(*) FROM enrollments WHERE student_id=s.id AND status='completed') AS result_count FROM students s JOIN users u ON u.id=s.user_id WHERE s.department=? AND (s.student_id LIKE ? OR s.first_name LIKE ? OR s.last_name LIKE ? OR u.email LIKE ?) ORDER BY s.student_id",[await departmentFor(req.user.id),q,q,q,q])});
}));
router.get('/courses',route(async(req,res) => res.json(await all('SELECT c.* FROM courses c JOIN programmes p ON p.id=c.programme_id JOIN departments d ON d.id=p.department_id JOIN semesters t ON t.id=c.semester_id WHERE c.is_active=1 AND p.is_active=1 AND d.is_active=1 AND t.is_active=1 AND d.name=? ORDER BY c.course_code',[await departmentFor(req.user.id)]))));
router.get('/reference-data',route(async(req,res) => res.json({sessions:await all('SELECT * FROM academic_sessions WHERE is_active=1 ORDER BY is_current DESC,name DESC'),semesters:await all('SELECT * FROM semesters WHERE is_active=1 ORDER BY term_order')})));
router.get('/activity',route(async(req,res) => res.json((await all('SELECT * FROM audit_logs WHERE user_id=? ORDER BY id DESC LIMIT 50',[req.user.id])).map(row=>{let details=null;try{details=JSON.parse(row.details);}catch{}return {...row,details};}))));
router.get('/stats',route(async(req,res) => {
  const department=await departmentFor(req.user.id);
  res.json(await get(`SELECT
    (SELECT COUNT(*) FROM students WHERE status='active' AND department=?) AS active_students,
    (SELECT COUNT(*) FROM enrollments e JOIN students s ON s.id=e.student_id WHERE e.status='enrolled' AND s.department=?) AS pending_results,
    (SELECT COUNT(*) FROM enrollments e JOIN students s ON s.id=e.student_id WHERE e.status='completed' AND s.department=? AND e.academic_session=COALESCE((SELECT name FROM academic_sessions WHERE is_current=1),(SELECT MAX(e2.academic_session) FROM enrollments e2 JOIN students s2 ON s2.id=e2.student_id WHERE s2.department=?))) AS published_this_session`,[department,department,department,department]));
}));
router.get(['/student/:studentId','/students/:studentId','/student/:studentId/transcript'],route(async(req,res) => {
  const student=await scopedStudent(req,req.params.studentId);
  const records=await loadRecords('s.id=?',[student.id]);
  const transcript=req.path.endsWith('/transcript');
  await audit(req,transcript?'TRANSCRIPT_GENERATED':'STUDENT_RECORDS_VIEWED','student',student.id);
  res.json({student,records,...(transcript?{generatedAt:new Date().toISOString()}:{})});
}));
router.get('/students/:studentId/enrollments',route(async(req,res) => {
  const student=await scopedStudent(req,req.params.studentId);
  res.json(await all("SELECT e.*,e.id AS enrollment_id,c.course_code,c.course_name,c.credits FROM enrollments e JOIN courses c ON c.id=e.course_id WHERE e.student_id=? AND e.status IN ('enrolled','completed') ORDER BY e.academic_session DESC,e.id DESC",[student.id]));
}));
const enrollmentsQuery='SELECT e.*,e.id AS enrollment_id,s.student_id AS matriculation_number,s.first_name,s.last_name,s.program,s.year,c.course_code,c.course_name,c.credits FROM enrollments e JOIN students s ON s.id=e.student_id JOIN courses c ON c.id=e.course_id';
router.get('/enrollments',route(async(req,res) => res.json(await all(enrollmentsQuery+' WHERE s.department=? ORDER BY e.academic_session DESC,e.id DESC',[await departmentFor(req.user.id)]))));
router.post(['/enrollments','/enrollment'],route(async(req,res) => {
  const b=req.body;
  if(!positiveId(b.studentId)||!positiveId(b.courseId)) throw fail(400,'Valid student and course IDs are required');
  const result=await transaction(async () => {
    const student=await scopedStudent(req,b.studentId);
    if(student.status!=='active') throw fail(400,'Only active students can register courses');
    const session=await get('SELECT * FROM academic_sessions WHERE is_active=1 AND '+(b.sessionId!==undefined?'id=?':'name=?'),[b.sessionId??b.academicSession]);
    const semester=await get('SELECT * FROM semesters WHERE is_active=1 AND '+(b.semesterId!==undefined?'id=?':'name=?'),[b.semesterId??b.semester]);
    if(!session||!semester) throw fail(400,'Select an active academic session and semester');
    const course=await get('SELECT c.*,p.name AS programme,d.name AS programme_department FROM courses c JOIN programmes p ON p.id=c.programme_id JOIN departments d ON d.id=p.department_id WHERE c.id=? AND c.is_active=1 AND p.is_active=1 AND d.is_active=1',[b.courseId]);
    if(!course) throw fail(404,'Active course not found');
    if(course.programme_department!==student.department||course.programme!==student.program||course.level!==student.year*100||course.semester_id!==semester.id) throw fail(400,'Course must match student department, programme, level and semester');
    if(await get('SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND academic_session=? AND semester=?',[student.id,course.id,session.name,semester.name])) throw fail(409,'Student is already registered for this course and term');
    const row=await run('INSERT INTO enrollments(student_id,course_id,academic_session,semester) VALUES(?,?,?,?)',[student.id,course.id,session.name,semester.name]);
    await audit(req,'ENROLLMENT_CREATED','enrollment',row.lastID,{studentId:student.id,courseId:course.id,academicSession:session.name,semester:semester.name});
    return row;
  });
  res.status(201).json({message:'Course registered',enrollmentId:result.lastID});
}));
const submitGrade=route(async(req,res) => {
  const b=req.body;
  if(typeof b.score!=='number'||!Number.isInteger(b.score)||b.score<0||b.score>100) throw fail(400,'Score must be a whole number from 0 to 100');
  const after=gradeForScore(b.score);
  await transaction(async () => {
    let enrollment;
    if(req.params.enrollmentId) {
      if(!positiveId(req.params.enrollmentId)) throw fail(400,'Invalid enrollment ID');
      enrollment=await get('SELECT * FROM enrollments WHERE id=?',[req.params.enrollmentId]);
    } else {
      if(!positiveId(b.studentId)||!positiveId(b.courseId)||!text(b.academicSession,20)||!text(b.semester,100)) throw fail(400,'Select a valid course registration');
      enrollment=await get('SELECT * FROM enrollments WHERE student_id=? AND course_id=? AND academic_session=? AND semester=?',[b.studentId,b.courseId,b.academicSession,b.semester]);
    }
    if(!enrollment) throw fail(400,'An existing registration is required');
    const student=await scopedStudent(req,enrollment.student_id);
    if(student.status!=='active'||!['enrolled','completed'].includes(enrollment.status)) throw fail(400,'Only active student registrations can be graded');
    if(enrollment.score!==null&&Math.abs(b.score-enrollment.score)>5&&!text(b.reason,1000)) throw fail(400,'A reason is required for score changes over five points');
    await run("UPDATE enrollments SET score=?,grade=?,final_grade=?,status='completed',updated_at=datetime('now') WHERE id=?",[b.score,after.grade,after.point,enrollment.id]);
    await audit(req,'GRADE_SUBMITTED','enrollment',enrollment.id,{studentId:student.id,before:{score:enrollment.score,grade:enrollment.grade},after:{score:b.score,...after},reason:typeof b.reason==='string'?b.reason.trim():null});
  });
  res.json({message:'Result saved',score:b.score,...after});
});
router.post('/results',submitGrade);
router.patch('/enrollment/:enrollmentId/grade',submitGrade);
module.exports=router;
module.exports.gradeForScore=gradeForScore;
module.exports.recordsQuery=recordsQuery;
