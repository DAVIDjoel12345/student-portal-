const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
const route = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res)).catch(next);
const positiveId = value => typeof value !== 'boolean' && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
const text = (value, max = 200) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const passwordValid = value => typeof value === 'string' && value.length >= 12 && Buffer.byteLength(value) <= 72;
const audit = async (req, action, resourceType, resourceId = null, details = null) => {
  await require('../config/db').run('INSERT INTO audit_logs(user_id,action,resource_type,resource_id,ip_address,details) VALUES(?,?,?,?,?,?)', [req.user.id, action, resourceType, resourceId, req.ip, details ? JSON.stringify(details) : null]);
};
module.exports = { fail, route, positiveId, text, passwordValid, audit };
