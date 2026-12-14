const express = require('express');
const bcrypt = require('bcryptjs');
const { get, run, all, transaction } = require('../config/db');
const { authenticateToken, requireRole } = require('../middleware/auth');
const { route, fail, positiveId, text, passwordValid, audit } = require('../services/http');
const router = express.Router();
router.use(authenticateToken, requireRole('admin'));
const tables = { departments: 'departments', programmes: 'programmes', sessions: 'academic_sessions', semesters: 'semesters', courses: 'courses' };
const matches = (rows, q) => rows.filter(row => JSON.stringify(row).toLowerCase().includes(String(q || '').toLowerCase()));
const activeDepartment = name => get('SELECT * FROM departments WHERE name=? AND is_active=1', [name]);
const find = async (table, id) => {
  if (!positiveId(id)) throw fail(400, 'Invalid record ID');
  const row = await get(`SELECT * FROM ${table} WHERE id=?`, [id]);
  if (!row) throw fail(404, 'Record not found');
  return row;
};
router.get('/stats', route(async (req, res) => {
  res.json(await get(`SELECT
    (SELECT COUNT(*) FROM users WHERE role='student') AS students,
    (SELECT COUNT(*) FROM users WHERE role='staff') AS staff,
    (SELECT COUNT(*) FROM users WHERE status='active') AS active_users,
    (SELECT COUNT(*) FROM users WHERE status<>'active') AS inactive_users,
    (SELECT COUNT(*) FROM courses) AS total_courses,
    (SELECT COUNT(*) FROM departments) AS total_departments,
    (SELECT COUNT(*) FROM programmes) AS total_programmes,
    (SELECT name FROM academic_sessions WHERE is_current=1) AS current_academic_session`));
}));
router.get('/users', route(async (req, res) => {
  const q = `%${String(req.query.q || '')}%`;
  const users = await all('SELECT id,login_id,email,role,display_name,program,department,status,created_at FROM users WHERE login_id LIKE ? OR email LIKE ? OR display_name LIKE ? ORDER BY id DESC', [q,q,q]);
  res.json({ users: users.map(user => ({ ...user, is_active: user.status === 'active' })) });
}));
router.post('/users', route(async (req, res) => {
  const { loginId, email, password, role, displayName, department } = req.body;
  if (!text(loginId,100) || !text(email,254) || !/^\S+@\S+\.\S+$/.test(email.trim()) || !passwordValid(password) || !['staff','admin'].includes(role) || !text(displayName)) throw fail(400, 'Enter a valid login, name, email, role and password (12 characters minimum, 72 bytes maximum)');
  if (role === 'staff' && (!text(department) || !await activeDepartment(department))) throw fail(400, 'Select an active department for staff');
  const hash = await bcrypt.hash(password,12);
  const result = await transaction(async () => {
    if (await get('SELECT id FROM users WHERE login_id=? OR lower(email)=lower(?)',[loginId.trim(),email.trim()])) throw fail(409,'Login ID or email already exists');
    const created = await run("INSERT INTO users(login_id,email,password_hash,role,display_name,department) VALUES(?,?,?,?,?,?)", [loginId.trim(),email.trim(),hash,role,displayName.trim(),role === 'staff' ? department : null]);
    await audit(req,'USER_CREATED','user',created.lastID,{role});
    return created;
  });
  res.status(201).json({message:'User created successfully',userId:result.lastID});
}));
router.patch('/users/:userId/status', route(async (req,res) => {
  const {isActive,reason} = req.body;
  if (typeof isActive !== 'boolean' || !text(reason,1000)) throw fail(400,'A boolean status and reason are required');
  if (Number(req.params.userId) === req.user.id) throw fail(400,'You cannot change your own access');
  await transaction(async () => {
    await find('users',req.params.userId);
    const status = isActive ? 'active' : 'suspended';
    await run('UPDATE users SET status=?,token_version=token_version+1,otp_hash=NULL,otp_expires_at=NULL WHERE id=?',[status,req.params.userId]);
    await run('UPDATE students SET status=? WHERE user_id=?',[status,req.params.userId]);
    await audit(req,isActive ? 'USER_ACTIVATED' : 'USER_SUSPENDED','user',req.params.userId,{reason});
  });
  res.json({message:'Account access updated'});
}));
router.patch('/users/:userId/role', route(async(req,res) => {
  const {role,reason} = req.body;
  if (!['admin','staff'].includes(role) || !text(reason,1000) || reason.trim().length<10 || Number(req.params.userId) === req.user.id) throw fail(400,'Invalid role change or reason');
  await transaction(async () => {
    const user = await find('users',req.params.userId);
    if(user.role === 'student') throw fail(400,'Student roles cannot be changed');
    if(role === 'staff' && !await activeDepartment(user.department)) throw fail(400,'Assign an active department before changing this account to staff');
    await run('UPDATE users SET role=?,token_version=token_version+1,otp_hash=NULL,otp_expires_at=NULL WHERE id=?',[role,user.id]);
    await audit(req,'ROLE_UPDATED','user',user.id,{before:user.role,role,reason});
  });
  res.json({message:'Role updated'});
}));
router.patch('/users/:userId/department',route(async(req,res) => {
  const {department} = req.body;
  if(!text(department) || !await activeDepartment(department)) throw fail(400,'Select an active department');
  await transaction(async () => {
    const user = await find('users',req.params.userId);
    if(user.role === 'student') throw fail(400,'Student departments are determined by their programme');
    await run('UPDATE users SET department=? WHERE id=?',[department,user.id]);
    await audit(req,'DEPARTMENT_UPDATED','user',user.id,{department});
  });
  res.json({message:'Department updated'});
}));
router.get('/catalog',route(async(req,res) => {
  res.json({
    departments:await all('SELECT * FROM departments ORDER BY name'),
    programmes:await all('SELECT p.*,d.name AS department,d.is_active AS department_active FROM programmes p JOIN departments d ON d.id=p.department_id ORDER BY p.name'),
    sessions:await all('SELECT * FROM academic_sessions ORDER BY name DESC'),
    semesters:await all('SELECT * FROM semesters ORDER BY term_order'),
    courses:await all('SELECT c.*,p.name AS programme,COALESCE(d.name,c.department) AS department,s.name AS semester FROM courses c LEFT JOIN programmes p ON p.id=c.programme_id LEFT JOIN departments d ON d.id=p.department_id LEFT JOIN semesters s ON s.id=c.semester_id ORDER BY c.course_code')
  });
}));
const validateCourse = async b => {
  if(!text(b.courseCode,20) || !text(b.courseName) || !Number.isInteger(b.credits) || b.credits<1 || b.credits>6 || ![100,200,300,400,500,600,700,800].includes(b.level) || !positiveId(b.programmeId) || !positiveId(b.semesterId)) throw fail(400,'Invalid course details');
  const programme=await get('SELECT p.id,d.name AS department FROM programmes p JOIN departments d ON d.id=p.department_id WHERE p.id=? AND p.is_active=1 AND d.is_active=1',[b.programmeId]);
  if(!programme || !await get('SELECT id FROM semesters WHERE id=? AND is_active=1',[b.semesterId])) throw fail(400,'Select an active programme and semester');
  return programme;
};
router.post('/catalog/:kind',route(async(req,res) => {
  const {kind}=req.params, b=req.body;
  if(!tables[kind]) throw fail(400,'Invalid catalogue kind');
  await transaction(async () => {
    let result;
    if(kind === 'courses') {
      const programme=await validateCourse(b);
      result=await run('INSERT INTO courses(course_code,course_name,credits,programme_id,level,semester_id,department) VALUES(?,?,?,?,?,?,?)',[b.courseCode.trim().toUpperCase(),b.courseName.trim(),b.credits,b.programmeId,b.level,b.semesterId,programme.department]);
    } else {
      if(!text(b.name)) throw fail(400,'A valid name is required');
      const name=b.name.trim();
      if(kind==='departments') result=await run('INSERT INTO departments(name) VALUES(?)',[name]);
      if(kind==='sessions') {
        if(!/^\d{4}\/\d{4}$/.test(name) || Number(name.slice(5))!==Number(name.slice(0,4))+1) throw fail(400,'Use consecutive academic years, for example 2026/2027');
        result=await run('INSERT INTO academic_sessions(name) VALUES(?)',[name]);
      }
      if(kind==='programmes') {
        if(!positiveId(b.departmentId) || !await get('SELECT id FROM departments WHERE id=? AND is_active=1',[b.departmentId])) throw fail(400,'Select an active department');
        if(await get('SELECT id FROM programmes WHERE lower(name)=lower(?) AND department_id=?',[name,b.departmentId])) throw fail(409,'Programme already exists in this department');
        result=await run('INSERT INTO programmes(name,department_id) VALUES(?,?)',[name,b.departmentId]);
      }
      if(kind==='semesters') {
        if(!Number.isInteger(b.termOrder)||b.termOrder<1||b.termOrder>10) throw fail(400,'Invalid semester order');
        if(await get('SELECT id FROM semesters WHERE lower(name)=lower(?) OR term_order=?',[name,b.termOrder])) throw fail(409,'Semester name or order already exists');
        result=await run('INSERT INTO semesters(name,term_order) VALUES(?,?)',[name,b.termOrder]);
      }
    }
    await audit(req,'CATALOG_ITEM_CREATED',kind,result.lastID);
  });
  res.status(201).json({message:'Catalogue item created'});
}));
router.patch('/catalog/courses/:id',route(async(req,res) => {
  await transaction(async () => {
    const before=await find('courses',req.params.id), b=req.body;
    if(typeof b.isActive!=='boolean') throw fail(400,'isActive must be boolean');
    // Deactivation must work even when the parent programme has been deactivated.
    const detailsChanged=b.courseCode!==before.course_code || b.courseName!==before.course_name || b.credits!==before.credits || b.programmeId!==before.programme_id || b.level!==before.level || b.semesterId!==before.semester_id;
    let department=before.department;
    if(detailsChanged || b.isActive) department=(await validateCourse(b)).department;
    if(await get('SELECT id FROM enrollments WHERE course_id=? LIMIT 1',[before.id])) {
      if(b.credits!==before.credits || b.programmeId!==before.programme_id || b.level!==before.level || b.semesterId!==before.semester_id) throw fail(409,'Registered courses must retain their credits, programme, level and semester. Create a new course instead.');
    }
    await run('UPDATE courses SET course_code=?,course_name=?,credits=?,programme_id=?,level=?,semester_id=?,department=?,is_active=? WHERE id=?',[b.courseCode.trim().toUpperCase(),b.courseName.trim(),b.credits,b.programmeId,b.level,b.semesterId,department,b.isActive?1:0,before.id]);
    await audit(req,'COURSE_UPDATED','course',before.id,{before,after:b});
  });
  res.json({message:'Course updated'});
}));
router.patch('/catalog/:type/:id/status',route(async(req,res) => {
  const table=tables[req.params.type];
  if(!table || req.params.type==='courses') throw fail(400,'Invalid catalogue type');
  if(typeof req.body.isActive!=='boolean') throw fail(400,'isActive must be boolean');
  await transaction(async () => {
    const row=await find(table,req.params.id);
    if(table==='academic_sessions' && row.is_current && !req.body.isActive) throw fail(400,'The current session cannot be deactivated');
    if(table==='programmes' && req.body.isActive && !await get('SELECT id FROM departments WHERE id=? AND is_active=1',[row.department_id])) throw fail(400,'Activate the department first');
    await run(`UPDATE ${table} SET is_active=? WHERE id=?`,[req.body.isActive?1:0,row.id]);
    await audit(req,'CATALOG_STATUS_UPDATED',req.params.type,row.id,{isActive:req.body.isActive});
  });
  res.json({message:'Catalogue status updated'});
}));
router.patch('/catalog/sessions/:id/current',route(async(req,res) => {
  await transaction(async () => {
    const session=await find('academic_sessions',req.params.id);
    if(!session.is_active) throw fail(400,'Select an active session');
    await run('UPDATE academic_sessions SET is_current=0 WHERE is_current=1');
    await run('UPDATE academic_sessions SET is_current=1 WHERE id=?',[session.id]);
    await audit(req,'CURRENT_SESSION_SET','session',session.id);
  });
  res.json({message:'Current session updated'});
}));
const auditRows = () => all('SELECT a.*,u.login_id,u.role FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC');
router.get('/audit-logs',route(async(req,res) => {
  const limit=Number(req.query.limit||100);
  if(!Number.isInteger(limit)||limit<1||limit>500) throw fail(400,'Limit must be between 1 and 500');
  res.json(matches(await auditRows(),req.query.q).slice(0,limit));
}));
router.get('/audit-logs/export',route(async(req,res) => {
  const columns=['id','user_id','action','resource_type','resource_id','ip_address','details','created_at'];
  const cell=value=>'"'+String(value??'').replace(/^(\s*)([=+@-])/,"'$1$2").replace(/"/g,'""')+'"';
  const rows=matches(await auditRows(),req.query.q);
  res.type('text/csv').attachment('audit-logs.csv').send([columns.join(','),...rows.map(row=>columns.map(key=>cell(row[key])).join(','))].join('\r\n'));
}));
router.get('/students',route(async(req,res) => res.json(matches(await all("SELECT s.*,(SELECT COUNT(*) FROM enrollments WHERE student_id=s.id AND status='completed') AS results FROM students s ORDER BY s.id DESC"),req.query.q))));
router.get('/results',route(async(req,res) => res.json(matches(await all("SELECT e.*,s.student_id,s.first_name,s.last_name,c.course_code,c.course_name,(SELECT u.login_id FROM audit_logs a JOIN users u ON u.id=a.user_id WHERE a.resource_type='enrollment' AND a.resource_id=e.id AND a.action='GRADE_SUBMITTED' ORDER BY a.id DESC LIMIT 1) AS entered_by FROM enrollments e JOIN students s ON s.id=e.student_id JOIN courses c ON c.id=e.course_id WHERE e.status='completed' ORDER BY e.id DESC"),req.query.q))));
router.get('/my-activity',route(async(req,res) => res.json(await all('SELECT a.*,u.login_id,u.role FROM audit_logs a JOIN users u ON u.id=a.user_id WHERE a.user_id=? ORDER BY a.id DESC LIMIT 50',[req.user.id]))));
module.exports=router;
