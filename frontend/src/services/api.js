import { normalizeApiBase } from './apiBase';
const API_BASE_URL = normalizeApiBase(import.meta.env.VITE_API_URL);
export class ApiError extends Error {
  constructor(message, status = 0) { super(message); this.name = 'ApiError'; this.status = status; }
}
const expired = data => { if (data?.code === 'SESSION_EXPIRED') window.dispatchEvent(new Event('portal:session-expired')); };
const request = async (path, options = {}) => {
  let response;
  try {
    const token = sessionStorage.getItem('token');
    response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) } });
  } catch { throw new ApiError('Cannot reach the backend. Check that the API is online and its address and allowed website origin are configured correctly.'); }
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) { expired(data); throw new ApiError(data?.error || `Request failed (${response.status})`, response.status); }
  if (response.status !== 204 && data === null) throw new ApiError('The server returned an unexpected response.', response.status);
  return data;
};
const download = async (path, name) => {
  let response;
  try { response = await fetch(`${API_BASE_URL}${path}`, { headers: { Authorization: `Bearer ${sessionStorage.getItem('token') || ''}` } }); }
  catch { throw new ApiError('Cannot reach the backend. Check that the API is online and its address and allowed website origin are configured correctly.'); }
  if (!response.ok) { const data = await response.json().catch(() => null); expired(data); throw new ApiError(data?.error || `Request failed (${response.status})`, response.status); }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a'); link.href = url; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};
export const recordService = { getRecords: () => request('/records') };
export const staffService = { getStudents: (query = '') => request(`/records/catalog${query}`), getStudent: (id) => request(`/records/students/${id}`), getStudentEnrollments: (id) => request(`/records/students/${id}/enrollments`), getActivity: () => request('/records/activity'), getCourses: () => request('/records/courses'), getAcademicTerms: () => request('/records/reference-data'), registerCourse: (payload) => request('/records/enrollments', { method: 'POST', body: JSON.stringify(payload) }), getStats: () => request('/records/stats'), saveResult: (payload) => request('/records/results', { method: 'POST', body: JSON.stringify(payload) }) };
export const adminService = { getStats: () => request('/admin/stats'), getUsers: (query = '') => request(`/admin/users${query}`), getCatalog: () => request('/admin/catalog'), createCatalogItem: (kind, payload) => request(`/admin/catalog/${kind}`, { method: 'POST', body: JSON.stringify(payload) }), updateCourse: (id, payload) => request(`/admin/catalog/courses/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }), setCatalogStatus: (type, id, isActive) => request(`/admin/catalog/${type}/${id}/status`, { method: 'PATCH', body: JSON.stringify({ isActive }) }), setCurrentSession: (id) => request(`/admin/catalog/sessions/${id}/current`, { method: 'PATCH' }), createUser: (payload) => request('/admin/users', { method: 'POST', body: JSON.stringify(payload) }), setUserActive: (id, isActive, reason) => request(`/admin/users/${id}/status`, { method: 'PATCH', body: JSON.stringify({ isActive, reason }) }), setUserRole: (id, role, reason) => request(`/admin/users/${id}/role`, { method: 'PATCH', body: JSON.stringify({ role, reason }) }), setDepartment: (id, department) => request(`/admin/users/${id}/department`, { method: 'PATCH', body: JSON.stringify({ department }) }), getAuditLogs: (query = '') => request(`/admin/audit-logs${query}`), exportAuditLogs: (query = '') => download(`/admin/audit-logs/export${query}`, 'audit-logs.csv'), getStudents: (query = '') => request(`/admin/students${query}`), getResults: (query = '') => request(`/admin/results${query}`), getMyActivity: () => request('/admin/my-activity') };
export const profileService = { getStudentProfile: () => request('/students/me'), getStudentCourses: () => request('/students/me/courses'), getActivity: () => request('/students/activity'), getStudentSummary: () => request('/students/summary'), updatePhone: (phone) => request('/students/me/phone', { method: 'PATCH', body: JSON.stringify({ phone }) }), changePassword: (currentPassword, newPassword) => request('/students/me/password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }) };
export const authService = { login: (credentials) => request('/auth/login', { method: 'POST', body: JSON.stringify(credentials) }), verifyOtp: (payload) => request('/auth/verify-otp', { method: 'POST', body: JSON.stringify(payload) }), logout: async () => sessionStorage.removeItem('token'), getCurrentUser: () => request('/auth/me') };
export const studentService = { createStudent: (data) => request('/students', { method: 'POST', body: JSON.stringify(data) }) };
const api = { request };
export default api;
