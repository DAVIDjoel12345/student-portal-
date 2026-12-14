const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { get, run, transaction } = require('../config/db');
const { route, fail, positiveId, text } = require('../services/http');
const { hashOtp, sendOtpEmail } = require('../services/otp');
const { authenticateToken } = require('../middleware/auth');
const router = express.Router();
const tokenOptions={expiresIn:'2h',issuer:'academic-record-portal',audience:'academic-record-portal-client'};
router.post('/login',route(async(req,res) => {
  const {loginId,password}=req.body;
  if(!text(loginId,100)||typeof password!=='string'||password.length<8||Buffer.byteLength(password)>72) throw fail(400,'Invalid login details');
  const user=await get('SELECT * FROM users WHERE login_id=?',[loginId.trim()]);
  const matches=await bcrypt.compare(password,user?.password_hash||'$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy');
  if(!user||user.status!=='active'||(user.locked_until&&Date.parse(user.locked_until)>Date.now())||!matches) throw fail(401,'Invalid credentials or temporarily locked account');
  const otp=String(crypto.randomInt(100000,1000000)), hash=hashOtp(otp);
  await run('UPDATE users SET otp_hash=?,otp_expires_at=?,otp_attempts=0 WHERE id=?',[hash,new Date(Date.now()+5*60000).toISOString(),user.id]);
  try { await sendOtpEmail(user.email,otp,process.env.NODE_ENV==='production'); }
  catch {
    await run('UPDATE users SET otp_hash=NULL,otp_expires_at=NULL WHERE id=? AND otp_hash=?',[user.id,hash]);
    throw fail(503,'Unable to deliver your verification code. Try again later.');
  }
  res.json({mfaRequired:true,userId:user.id,message:'A verification code was sent to your registered email.'});
}));
router.post('/verify-otp',route(async(req,res) => {
  const {userId,otp}=req.body;
  if(!positiveId(userId)||typeof otp!=='string'||!/^\d{6}$/.test(otp)) throw fail(400,'A valid account and six-digit code are required');
  // Validate, count attempts and consume the code under the same transaction.
  // Failed attempts are returned rather than thrown so their updates commit.
  const result=await transaction(async () => {
    const user=await get('SELECT * FROM users WHERE id=?',[userId]);
    if(!user||user.status!=='active'||!user.otp_hash||!user.otp_expires_at||Date.parse(user.otp_expires_at)<=Date.now()||(user.locked_until&&Date.parse(user.locked_until)>Date.now())) return {error:'Code expired or account temporarily locked'};
    if(hashOtp(otp)!==user.otp_hash) {
      await run('UPDATE users SET otp_attempts=otp_attempts+1,locked_until=CASE WHEN otp_attempts>=2 THEN ? ELSE locked_until END WHERE id=?',[new Date(Date.now()+15*60000).toISOString(),user.id]);
      return {error:'Incorrect verification code'};
    }
    await run('UPDATE users SET otp_hash=NULL,otp_expires_at=NULL,otp_attempts=0,locked_until=NULL WHERE id=?',[user.id]);
    await run("INSERT INTO audit_logs(user_id,action,resource_type,resource_id,ip_address) VALUES(?,'SIGN_IN','user',?,?)",[user.id,user.id,req.ip]);
    return {token:jwt.sign({id:user.id,role:user.role,loginId:user.login_id,version:user.token_version},process.env.JWT_SECRET,tokenOptions),user:{id:user.id,loginId:user.login_id,role:user.role,displayName:user.display_name}};
  });
  if(result.error) throw fail(401,result.error);
  res.json(result);
}));
router.get('/me',authenticateToken,route(async(req,res) => res.json(await get('SELECT id,login_id,email,role,display_name,program,department,status FROM users WHERE id=?',[req.user.id]))));
module.exports=router;
