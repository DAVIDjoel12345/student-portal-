const bcrypt = require('bcryptjs');
const { get, run, transaction } = require('../config/db');
const { text } = require('./http');

// Explicit service variables manage one admin account. Never seed defaults.
const provisionConfiguredAdmin = async (env = process.env) => {
  const login = env.ADMIN_LOGIN_ID || env.BOOTSTRAP_ADMIN_LOGIN;
  const password = env.ADMIN_PASSWORD || env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!login && !password) return { configured: false };
  const email = env.ADMIN_EMAIL || env.BOOTSTRAP_ADMIN_EMAIL;
  const name = env.ADMIN_DISPLAY_NAME || env.BOOTSTRAP_ADMIN_NAME;
  if (!text(login, 100) || !text(email, 254) || !/^\S+@\S+\.\S+$/.test(email.trim()) || !(typeof password === 'string' && password.length >= 8 && Buffer.byteLength(password) <= 72)) {
    throw new Error('Configured admin requires ADMIN_LOGIN_ID, ADMIN_EMAIL and ADMIN_PASSWORD (at least 8 characters, at most 72 UTF-8 bytes; 12+ characters recommended). BOOTSTRAP_ADMIN_* names are also supported.');
  }
  const loginId = login.trim(), address = email.trim();
  return transaction(async () => {
    const user = await get('SELECT * FROM users WHERE login_id=?', [loginId]);
    if (user && user.role !== 'admin') throw new Error('Configured admin login belongs to a non-admin account; choose a different login ID');
    const emailOwner = await get('SELECT id FROM users WHERE lower(email)=lower(?)', [address]);
    if (emailOwner && emailOwner.id !== user?.id) throw new Error('Configured admin email belongs to another account');
    if (!user) {
      const result = await run("INSERT INTO users(login_id,email,password_hash,role,display_name) VALUES(?,?,?,'admin',?)", [loginId,address,await bcrypt.hash(password,12),text(name)?name.trim():'Portal Administrator']);
      await run("INSERT INTO audit_logs(user_id,action,resource_type,resource_id) VALUES(?,'CONFIGURED_ADMIN_CREATED','user',?)",[result.lastID,result.lastID]);
      return { configured: true, created: true };
    }
    const passwordChanged = !await bcrypt.compare(password,user.password_hash);
    const emailChanged = user.email !== address;
    const displayName = text(name) ? name.trim() : user.display_name;
    if (passwordChanged || emailChanged || displayName !== user.display_name) {
      await run('UPDATE users SET password_hash=?,email=?,display_name=?,token_version=token_version+?,otp_hash=NULL,otp_expires_at=NULL,otp_attempts=0,locked_until=NULL,updated_at=datetime(\'now\') WHERE id=?', [passwordChanged?await bcrypt.hash(password,12):user.password_hash,address,displayName,passwordChanged||emailChanged?1:0,user.id]);
      await run("INSERT INTO audit_logs(user_id,action,resource_type,resource_id) VALUES(?,'CONFIGURED_ADMIN_UPDATED','user',?)",[user.id,user.id]);
    }
    return { configured: true, created: false, passwordChanged };
  });
};
module.exports = { provisionConfiguredAdmin };
