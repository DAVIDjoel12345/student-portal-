const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
process.env.DATABASE_PATH=':memory:';
const {runMigrations}=require('../scripts/migrate');
const {get,run,closeDb}=require('../config/db');
const {provisionConfiguredAdmin}=require('../services/configuredAdmin');
const bcrypt=require('bcryptjs');
const config={ADMIN_LOGIN_ID:'configured-admin',ADMIN_EMAIL:'admin@example.test',ADMIN_PASSWORD:'Private-configured-password!',ADMIN_DISPLAY_NAME:'Administrator'};
before(runMigrations);
after(closeDb);
test('no credentials means no default administrator',async()=>{
 assert.deepEqual(await provisionConfiguredAdmin({}),{configured:false});
 assert.equal((await get('SELECT COUNT(*) AS count FROM users')).count,0);
});
test('Railway variables create an administrator and unchanged credentials preserve sessions',async()=>{
 assert.equal((await provisionConfiguredAdmin(config)).created,true);
 const before=await get('SELECT * FROM users WHERE login_id=?',[config.ADMIN_LOGIN_ID]);
 assert.equal(before.role,'admin');assert.ok(await bcrypt.compare(config.ADMIN_PASSWORD,before.password_hash));
 await provisionConfiguredAdmin(config);
 const after=await get('SELECT * FROM users WHERE id=?',[before.id]);
 assert.equal(after.password_hash,before.password_hash);assert.equal(after.token_version,before.token_version);
});
test('configured password changes reset lockouts and revoke existing sessions',async()=>{
 await run("UPDATE users SET otp_hash='old',locked_until='2099-01-01T00:00:00Z' WHERE login_id=?",[config.ADMIN_LOGIN_ID]);
 const changed={...config,ADMIN_PASSWORD:'New-private-configured-password!'};
 assert.equal((await provisionConfiguredAdmin(changed)).passwordChanged,true);
 const user=await get('SELECT * FROM users WHERE login_id=?',[config.ADMIN_LOGIN_ID]);
 assert.ok(await bcrypt.compare(changed.ADMIN_PASSWORD,user.password_hash));
 assert.equal(user.token_version,1);assert.equal(user.otp_hash,null);assert.equal(user.locked_until,null);
});
test('rejects partial credentials, weak passwords and takeover of another account',async()=>{
 await assert.rejects(provisionConfiguredAdmin({ADMIN_LOGIN_ID:'incomplete'}),/Configured admin requires/);
 await assert.rejects(provisionConfiguredAdmin({...config,ADMIN_PASSWORD:'short'}),/Configured admin requires/);
 await run("INSERT INTO users(login_id,email,password_hash,role) VALUES('staff','staff@example.test','unused','staff')");
 await assert.rejects(provisionConfiguredAdmin({...config,ADMIN_LOGIN_ID:'staff'}),/non-admin/);
 await assert.rejects(provisionConfiguredAdmin({...config,ADMIN_EMAIL:'staff@example.test'}),/another account/);
});

test('supports explicitly configured legacy passwords without seeding a default',async()=>{
 const legacy={...config,ADMIN_LOGIN_ID:'legacy-admin',ADMIN_EMAIL:'legacy@example.test',ADMIN_PASSWORD:'Private9!'};
 assert.equal((await provisionConfiguredAdmin(legacy)).created,true);
 const user=await get('SELECT password_hash FROM users WHERE login_id=?',[legacy.ADMIN_LOGIN_ID]);
 assert.ok(await bcrypt.compare(legacy.ADMIN_PASSWORD,user.password_hash));
});
