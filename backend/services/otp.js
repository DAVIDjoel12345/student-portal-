const crypto = require('crypto');
const hashOtp = value => crypto.createHmac('sha256', process.env.JWT_SECRET).update(String(value)).digest('hex');
const sendOtpEmail = async (email, otp, production) => {
  if (!production) { console.info(`Development OTP for ${email}: ${otp}`); return; }
  if (!process.env.BREVO_API_KEY || process.env.BREVO_API_KEY.includes('your-brevo') || !process.env.BREVO_FROM_EMAIL || process.env.BREVO_FROM_EMAIL.includes('your-verified')) throw new Error('Email verification is not configured');
  const { BrevoClient } = require('@getbrevo/brevo');
  const client = new BrevoClient({ apiKey: process.env.BREVO_API_KEY });
  await client.transactionalEmails.sendTransacEmail({ sender: { name: process.env.BREVO_FROM_NAME || 'Academic Record Portal', email: process.env.BREVO_FROM_EMAIL }, to: [{ email }], subject: 'Your academic portal verification code', textContent: `Your sign-in code is ${otp}. It expires in five minutes.` });
};
module.exports = { hashOtp, sendOtpEmail };
