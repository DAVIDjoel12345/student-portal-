const express = require('express');
const { body, validationResult } = require('express-validator');
const { get, run, all, transaction } = require('../config/db');
const { authenticateToken, requireRole } = require('../middleware/auth');
const bcrypt = require('bcryptjs');

const matches = (rows,q) => rows.filter(row=>JSON.stringify(row).toLowerCase().includes(String(q||'').toLowerCase()));
const router = express.Router();
router.use(authenticateToken, requireRole('admin'));

router.get('/stats', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const stats = await get(`SELECT
      (SELECT COUNT(*) FROM users WHERE role='student' AND status='active') AS total_students,
      (SELECT COUNT(*) FROM users WHERE role='staff') AS staff_count,
      (SELECT COUNT(*) FROM enrollments e JOIN students s ON s.id=e.student_id WHERE e.status='enrolled') AS pending_results,
      (SELECT COUNT(*) FROM enrollments e JOIN students s ON s.id=e.student_id WHERE e.status='completed') AS completed_results,
      (SELECT COALESCE(SUM(final_grade),0) FROM enrollments WHERE status='completed') AS total_points_earned,
      (SELECT COALESCE(SUM(credits),0) FROM courses) AS total_course_credits`);
    res.json({...stats,...await get(`SELECT (SELECT COUNT(*) FROM users WHERE role='student') AS students,(SELECT COUNT(*) FROM users WHERE role='staff') AS staff,(SELECT COUNT(*) FROM users WHERE status='active') AS active_users,(SELECT COUNT(*) FROM users WHERE status<>'active') AS inactive_users,(SELECT COUNT(*) FROM courses) AS total_courses,(SELECT COUNT(*) FROM departments) AS total_departments,(SELECT COUNT(*) FROM programmes) AS total_programmes,(SELECT name FROM academic_sessions WHERE is_current=1 LIMIT 1) AS current_academic_session`)});
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to load platform statistics' }); }
});

router.get('/users', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const users = await all('SELECT id,login_id,email,role,display_name,program,department,status,created_at FROM users ORDER BY created_at DESC LIMIT 500');
    res.json({users:users.filter(u=>`${u.login_id} ${u.email} ${u.display_name}`.toLowerCase().includes(String(req.query.q||'').toLowerCase())).map(u=>({...u,is_active:u.status==='active'}))});
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to load users' }); }
});

router.patch('/users/:userId/status', authenticateToken, requireRole('admin'), [body('isActive').isBoolean(), body('reason').trim().notEmpty()], async (req, res) => {
  const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid status value' });
  const status = req.body.isActive ? 'active' : 'suspended';
  if(Number(req.params.userId)===req.user.id)return res.status(400).json({error:'You cannot change your own access'});
  try {
    const result = await transaction(async()=>{const result=await run('UPDATE users SET status=?,token_version=token_version+1 WHERE id=?', [status, req.params.userId]);await run('UPDATE students SET status=? WHERE user_id=?',[status,req.params.userId]);return result;});
    if (!result.changes) return res.status(404).json({ error: 'User not found' });
    await run('INSERT INTO audit_logs(user_id,action,resource_type,resource_id,ip_address) VALUES(?,?,?,?,?)', [req.user.id, status === 'suspended' ? 'USER_SUSPENDED' : 'USER_ACTIVATED', 'user', req.params.userId, req.ip]);
    res.json({ message: `User ${status} successfully` });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to update user status' }); }
});

router.post('/users', authenticateToken, requireRole('admin'), [body('loginId').trim().notEmpty(), body('email').isEmail(), body('password').isString().isLength({ min: 12, max: 72 }), body('role').isIn(['staff', 'admin'])], async (req, res) => {
  const errors = validationResult(req); if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid user details' });
  const { loginId, email, password, role, displayName, program, department } = req.body;
  try {
    if(Buffer.byteLength(password)>72)return res.status(400).json({error:'Password must be at most 72 bytes'});
    const exists = await get('SELECT id FROM users WHERE login_id=? OR email=?', [loginId.trim(),email]);
    if (exists) return res.status(409).json({ error: 'Login ID already exists' });
    const hashed = await bcrypt.hash(password, 10);
    const result = await run('INSERT INTO users (login_id,email,password_hash,role,display_name,program,department,status) VALUES(?,?,?,?,?,?,?,\'active\')', [loginId.trim(), email, hashed, role, displayName || loginId.trim(), program || null, department || null]);
    await run('INSERT INTO audit_logs(user_id,action,resource_type,resource_id,ip_address) VALUES(?,?,?,?,?)', [req.user.id, 'USER_CREATED', 'user', result.lastID, req.ip]);
    res.status(201).json({ message: 'User created successfully', userId: result.lastID });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to create user' }); }
});

router.get('/catalog', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const departments = await all('SELECT * FROM departments');
    const programmes = await all('SELECT p.*,d.name AS department FROM programmes p LEFT JOIN departments d ON d.id=p.department_id');
    const sessions = await all('SELECT * FROM academic_sessions');
    const semesters = await all('SELECT * FROM semesters');
    const courses = await all('SELECT c.*,p.name AS programme,d.name AS department,s.name AS semester FROM courses c LEFT JOIN programmes p ON p.id=c.programme_id LEFT JOIN departments d ON d.id=p.department_id LEFT JOIN semesters s ON s.id=c.semester_id');
    res.json({ departments, programmes, sessions, semesters, courses });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to load catalog' }); }
});

router.use('/catalog',async(req,res,next)=>{
  if(req.method==='GET')return next();
  try{
    if(req.path.endsWith('/status')){
      if(typeof req.body.isActive!=='boolean')return res.status(400).json({error:'isActive must be boolean'});
      if(req.path.startsWith('/sessions/')&&!req.body.isActive&&await get('SELECT id FROM academic_sessions WHERE id=? AND is_current=1',[req.path.split('/')[2]]))return res.status(400).json({error:'The current session cannot be deactivated'});
      return next();
    }
    if(req.path.endsWith('/current'))return next();
    const b=req.body;const kind=req.path.split('/')[1];
    if(kind==='courses'){
      if(typeof b.courseCode!=='string'||!b.courseCode.trim()||typeof b.courseName!=='string'||!b.courseName.trim()||!Number.isInteger(b.credits)||b.credits<1||b.credits>6||![100,200,300,400,500,600,700,800].includes(b.level))return res.status(400).json({error:'Invalid course details'});
      const programme=await get('SELECT p.id FROM programmes p JOIN departments d ON d.id=p.department_id WHERE p.id=? AND p.is_active=1 AND d.is_active=1',[b.programmeId]);
      if(!programme||!await get('SELECT id FROM semesters WHERE id=? AND is_active=1',[b.semesterId]))return res.status(400).json({error:'Select an active programme and semester'});
    }else{
      if(typeof b.name!=='string'||!b.name.trim()||b.name.length>200)return res.status(400).json({error:'A valid name is required'});
      if(kind==='sessions'&&(!/^\d{4}\/\d{4}$/.test(b.name)||Number(b.name.slice(5))!==Number(b.name.slice(0,4))+1))return res.status(400).json({error:'Use consecutive years, for example 2026/2027'});
      if(kind==='semesters'&&(!Number.isInteger(b.termOrder)||b.termOrder<1||b.termOrder>10))return res.status(400).json({error:'Invalid semester order'});
      if(kind==='programmes'&&!await get('SELECT id FROM departments WHERE id=? AND is_active=1',[b.departmentId]))return res.status(400).json({error:'Select an active department'});
    }
    next();
  }catch(e){next(e);}
});
router.post('/catalog/:kind', authenticateToken, requireRole('admin'), async (req, res) => {
  const { kind } = req.params;
  if (!['departments','programmes','sessions','semesters','courses'].includes(kind)) return res.status(400).json({error:'Invalid catalogue kind'});
  const { name, departmentId, termOrder, courseCode, courseName, credits, programmeId, level, semesterId } = req.body;
  try {
    if (kind === 'departments') {
      await run('INSERT INTO departments (name) VALUES(?)', [name]);
    } else if (kind === 'programmes') {
      await run('INSERT INTO programmes (name, department_id) VALUES(?,?)', [name, departmentId]);
    } else if (kind === 'sessions') {
      await run('INSERT INTO academic_sessions (name) VALUES(?)', [name]);
    } else if (kind === 'semesters') {
      await run('INSERT INTO semesters (name, term_order) VALUES(?,?)', [name, termOrder]);
    } else if (kind === 'courses') {
      await run('INSERT INTO courses (course_code, course_name, credits, programme_id, level, semester_id) VALUES(?,?,?,?,?,?)', [courseCode, courseName, credits, programmeId, level, semesterId]);
    } else {
      return res.status(400).json({ error: 'Invalid catalog kind' });
    }
    await run('INSERT INTO audit_logs(user_id,action,resource_type,resource_id,ip_address) VALUES(?,?,?,?,?)', [req.user.id, 'CATALOG_ITEM_CREATED', 'catalog', null, req.ip]);
    res.status(201).json({ message: 'Catalog item created successfully' });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to create catalog item' }); }
});

router.patch('/catalog/courses/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  const { id } = req.params;
  const { courseCode, courseName, credits, programmeId, level, semesterId, isActive } = req.body;
  try {
    await run('UPDATE courses SET course_code=?, course_name=?, credits=?, programme_id=?, level=?, semester_id=?, is_active=? WHERE id=?', [courseCode, courseName, credits, programmeId, level, semesterId, isActive ? 1 : 0, id]);
    await run('INSERT INTO audit_logs(user_id,action,resource_type,resource_id,ip_address) VALUES(?,?,?,?,?)', [req.user.id, 'COURSE_UPDATED', 'course', id, req.ip]);
    res.json({ message: 'Course updated successfully' });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to update course' }); }
});

router.patch('/catalog/:type/:id/status', authenticateToken, requireRole('admin'), async (req, res) => {
  const { type, id } = req.params;
  const { isActive } = req.body;
  try {
    if (type === 'departments') {
      await run('UPDATE departments SET is_active=? WHERE id=?', [isActive ? 1 : 0, id]);
    } else if (type === 'programmes') {
      await run('UPDATE programmes SET is_active=? WHERE id=?', [isActive ? 1 : 0, id]);
    } else if (type === 'sessions') {
      await run('UPDATE academic_sessions SET is_active=? WHERE id=?', [isActive ? 1 : 0, id]);
    } else if (type === 'semesters') {
      await run('UPDATE semesters SET is_active=? WHERE id=?', [isActive ? 1 : 0, id]);
    } else {
      return res.status(400).json({ error: 'Invalid catalog type' });
    }
    await run('INSERT INTO audit_logs(user_id,action,resource_type,resource_id,ip_address) VALUES(?,?,?,?,?)', [req.user.id, 'CATALOG_STATUS_UPDATED', 'catalog', id, req.ip]);
    res.json({ message: 'Catalog status updated successfully' });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to update catalog status' }); }
});

router.patch('/catalog/sessions/:id/current', authenticateToken, requireRole('admin'), async (req, res) => {
  const { id } = req.params;
  try {
    if(!await get('SELECT id FROM academic_sessions WHERE id=? AND is_active=1',[id]))return res.status(404).json({error:'Active session not found'});
    await run('UPDATE academic_sessions SET is_current=CASE WHEN id=? THEN 1 ELSE 0 END',[id]);
    await run('INSERT INTO audit_logs(user_id,action,resource_type,resource_id,ip_address) VALUES(?,?,?,?,?)', [req.user.id, 'CURRENT_SESSION_SET', 'session', id, req.ip]);
    res.json({ message: 'Current session updated successfully' });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to set current session' }); }
});

router.get('/audit-logs', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const logs = await all('SELECT a.*,u.login_id,u.role FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 100');
    res.json(matches(logs,req.query.q).slice(0,Math.min(Number(req.query.limit)||100,500)));
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to load audit logs' }); }
});

router.get('/audit-logs/export', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const logs = await all('SELECT a.*,u.login_id,u.role FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC');
    const cell = value => '"' + String(value ?? '').replace(/^[=+@-]/, "'$&").replace(/"/g, '""') + '"';
    const csv = ['id,user_id,action,resource_type,resource_id,ip_address,details,created_at', ...matches(logs,req.query.q).map(log => ['id','user_id','action','resource_type','resource_id','ip_address','details','created_at'].map(key=>cell(log[key])).join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=audit-logs.csv');
    res.send(csv);
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to export audit logs' }); }
});

router.get('/students', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const students = await all("SELECT s.*,(SELECT COUNT(*) FROM enrollments WHERE student_id=s.id AND status='completed') AS results FROM students s ORDER BY s.id DESC");
    res.json(matches(students,req.query.q));
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to load students' }); }
});

router.get('/results', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const results = await all("SELECT e.*,s.student_id,s.first_name,s.last_name,c.course_code,c.course_name FROM enrollments e JOIN students s ON s.id=e.student_id JOIN courses c ON c.id=e.course_id WHERE e.status='completed' ORDER BY e.id DESC");
    res.json(matches(results,req.query.q));
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to load results' }); }
});

router.get('/my-activity', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const activity = await all('SELECT * FROM audit_logs WHERE user_id=? ORDER BY created_at DESC LIMIT 50', [req.user.id]);
    res.json(activity);
  } catch (error) { console.error(error); res.status(500).json({ error: 'Unable to load activity' }); }
});

router.patch('/users/:userId/role', async(req,res,next)=>{try{const {role,reason}=req.body;if(!['admin','staff'].includes(role)||typeof reason!=='string'||reason.trim().length<10||Number(req.params.userId)===req.user.id)return res.status(400).json({error:'Invalid role change'});const result=await run("UPDATE users SET role=?,token_version=token_version+1 WHERE id=? AND role<>'student'",[role,req.params.userId]);if(!result.changes)return res.status(404).json({error:'Account not found'});await run("INSERT INTO audit_logs(user_id,action,resource_type,resource_id,details) VALUES(?,'ROLE_UPDATED','user',?,?)",[req.user.id,req.params.userId,JSON.stringify({role,reason})]);res.json({message:'Role updated'});}catch(e){next(e);}});
router.patch('/users/:userId/department',async(req,res,next)=>{try{const {department}=req.body;if(!await get('SELECT id FROM departments WHERE name=? AND is_active=1',[department]))return res.status(400).json({error:'Select an active department'});const result=await run("UPDATE users SET department=? WHERE id=? AND role='staff'",[department,req.params.userId]);if(!result.changes)return res.status(404).json({error:'Staff account not found'});res.json({message:'Department updated'});}catch(e){next(e);}});
module.exports = router;
