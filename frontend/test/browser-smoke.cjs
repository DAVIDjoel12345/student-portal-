// Uses an isolated in-memory database; never accesses local portal accounts.
const path=require('path');
const root=path.resolve(__dirname,'../..');
process.env.NODE_ENV='test';process.env.JWT_SECRET='browser-test-only-secret-never-for-production-use';process.env.DATABASE_PATH=':memory:';process.env.CORS_ORIGIN='http://127.0.0.1:3100';
const {chromium}=require('playwright');const {spawn}=require('child_process');
const {run,closeDb}=require(path.join(root,'backend/config/db'));
const {runMigrations}=require(path.join(root,'backend/scripts/migrate'));
const bcrypt=require(path.join(root,'backend/node_modules/bcryptjs'));
let otp;const originalInfo=console.info;console.info=(message)=>{const match=/Development OTP for .*: (\d{6})/.exec(message);if(match)otp=match[1];else originalInfo(message);};
(async()=>{
 let server,vite,browser;
 try{
 await runMigrations();const hash=await bcrypt.hash('Browser-private-password!',4);
 for(const [id,role] of [[1,'admin'],[2,'staff'],[10,'student']])await run('INSERT INTO users(id,login_id,email,password_hash,role,display_name,department) VALUES(?,?,?,?,?,?,?)',[id,role,`${role}@example.test`,hash,role,`${role} Tester`,'Computer Science']);
 await run("INSERT INTO programmes(id,name,department_id) VALUES(1,'Computing',1)");await run("INSERT INTO students(id,user_id,student_id,first_name,last_name,department,program) VALUES(1,10,'student','Student','Tester','Computer Science','Computing')");await run("INSERT INTO courses(id,course_code,course_name,credits,department,programme_id,level,semester_id) VALUES(1,'CS1','Computing',3,'Computer Science',1,100,1)");
 const app=require(path.join(root,'backend/server'));server=app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});const api=`http://127.0.0.1:${server.address().port}/api`;
 vite=spawn(process.execPath,[path.join(root,'frontend/node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','3100','--strictPort'],{cwd:path.join(root,'frontend'),env:{...process.env,VITE_API_URL:api},stdio:['ignore','pipe','pipe']});
 await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error('Vite startup timeout')),15000);vite.stdout.on('data',chunk=>{if(chunk.toString().includes('http://127.0.0.1:3100')){clearTimeout(timeout);resolve();}});vite.once('exit',code=>{clearTimeout(timeout);reject(new Error('Vite exited '+code));});});
 browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE_PATH ? {executablePath:process.env.CHROME_EXECUTABLE_PATH} : require('fs').existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') ? {channel:'chrome'} : {}),args:['--no-first-run']});
 const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>{errors.push(`Unexpected dialog: ${dialog.message()}`);dialog.dismiss();});
 const login=async role=>{otp=null;await page.goto('http://127.0.0.1:3100/login');await page.getByLabel('Matriculation or staff ID').fill(role);await page.getByLabel('Password',{exact:true}).fill('Browser-private-password!');await page.getByRole('button',{name:'Continue'}).click();await page.getByLabel('Six digit verification code').waitFor();if(!otp)throw Error('No development code captured');await page.getByLabel('Six digit verification code').fill(otp);await page.getByRole('button',{name:'Verify and sign in'}).click();await page.waitForURL('http://127.0.0.1:3100/');};
 await login('admin');
 await page.route('**/api/auth/me',route=>route.abort());await page.reload();await page.getByRole('heading',{name:'Administration dashboard',exact:true}).waitFor();await page.unroute('**/api/auth/me');
 await page.goto('http://127.0.0.1:3100/profile?view=catalog');await page.getByRole('button',{name:/Departments/}).click();await page.getByLabel('Department name').fill('Engineering');await page.getByRole('button',{name:'Add department',exact:true}).click();await page.getByRole('cell',{name:'Engineering',exact:true}).waitFor();
 await page.getByRole('button',{name:/Courses/}).click();await page.getByRole('button',{name:'Edit',exact:true}).click();await page.getByLabel('Course title').fill('Computing revised');await page.getByRole('button',{name:'Save course changes'}).click();await page.getByRole('cell',{name:'Computing revised',exact:true}).waitFor();
 await page.evaluate(()=>sessionStorage.clear());await login('staff');await page.goto('http://127.0.0.1:3100/records');await page.getByRole('button',{name:'View profile'}).waitFor();
 const registration=page.locator('form').filter({has:page.getByRole('button',{name:'Register course',exact:true})});await registration.locator('select').nth(0).selectOption('1');await registration.locator('select').nth(1).selectOption('1');await registration.getByRole('button',{name:'Register course',exact:true}).click();await page.getByText('Course registered successfully.',{exact:true}).waitFor();
 const grade=page.locator('form').filter({has:page.getByRole('button',{name:'Save result',exact:true})});await grade.locator('select').nth(0).selectOption('1');await grade.getByLabel('Registered course').selectOption({index:1});await grade.getByLabel('Score (0–100)').fill('75');await grade.getByRole('button',{name:'Save result',exact:true}).click();await page.getByText('Result saved; GPA and CGPA recalculated.',{exact:true}).waitFor();
 await page.evaluate(()=>sessionStorage.clear());await login('student');await page.goto('http://127.0.0.1:3100/records');await page.getByRole('cell',{name:'Computing revised',exact:true}).waitFor();await page.goto('http://127.0.0.1:3100/profile');await page.getByLabel('Phone number',{exact:true}).fill('+2348012345678');await page.getByRole('button',{name:'Save phone number'}).click();await page.getByText('+2348012345678',{exact:false}).first().waitFor();
 await page.getByLabel('Current password').fill('Browser-private-password!');await page.getByLabel('New password (12+ characters)').fill('Changed-browser-password!');await page.getByRole('button',{name:'Change password',exact:true}).click();await page.waitForURL('**/login');
 if(errors.length)throw Error(errors.join('\n'));console.log('PASS: Chrome admin catalogue create/edit without prompts; staff registration/grading; student results/profile/password logout; no page errors.');
 }finally{await browser?.close();vite?.kill();if(server)await new Promise(resolve=>server.close(resolve));await closeDb();}
})().catch(error=>{console.error(error);process.exitCode=1;});
