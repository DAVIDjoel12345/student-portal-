const { all } = require('../config/db');
const gradeForScore = (score) => {
  if (!Number.isInteger(score) || score < 0 || score > 100) throw new Error('Score must be a whole number from 0 to 100');
  if (score >= 70) return { grade: 'A', point: 5 };
  if (score >= 60) return { grade: 'B', point: 4 };
  if (score >= 50) return { grade: 'C', point: 3 };
  if (score >= 45) return { grade: 'D', point: 2 };
  if (score >= 40) return { grade: 'E', point: 1 };
  return { grade: 'F', point: 0 };
};

const recordsQuery = `WITH semester_totals AS (
  SELECT e.student_id,e.academic_session,e.semester,ROUND(1.0*SUM(e.final_grade*c.credits)/NULLIF(SUM(c.credits),0),2) AS gpa,SUM(e.final_grade*c.credits) AS weighted_points,
  COALESCE(SUM(c.credits) FILTER (WHERE e.final_grade >= 1),0) AS credits_earned,SUM(c.credits) AS total_credits,
  json_group_array(json_object('id',e.id,'code',c.course_code,'name',c.course_name,'credits',c.credits,'grade',e.grade,'point',e.final_grade,'score',e.score)) AS courses
  FROM enrollments e JOIN courses c ON c.id=e.course_id WHERE e.status='completed' AND e.final_grade IS NOT NULL
  GROUP BY e.student_id,e.academic_session,e.semester
), calculated AS (
  SELECT st.*,ROUND(1.0*SUM(weighted_points) OVER (PARTITION BY student_id ORDER BY CAST(substr(academic_session,1,4) AS INTEGER),COALESCE((SELECT term_order FROM semesters WHERE name=semester),4),semester ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)/NULLIF(SUM(total_credits) OVER (PARTITION BY student_id ORDER BY CAST(substr(academic_session,1,4) AS INTEGER),COALESCE((SELECT term_order FROM semesters WHERE name=semester),4),semester ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW),0),2) AS cumulative_gpa
  FROM semester_totals st
)
SELECT c.*,s.student_id AS matriculation_number,s.department,s.first_name,s.last_name,s.program,s.year FROM calculated c JOIN students s ON s.id=c.student_id`;

const recordsOrder = ' ORDER BY c.student_id,c.academic_session DESC,COALESCE((SELECT term_order FROM semesters WHERE name=c.semester),4) DESC,c.semester DESC';
const loadRecords = async (filter, params) => (await all(recordsQuery + ' WHERE ' + filter + recordsOrder, params)).map(row => ({ ...row, courses: JSON.parse(row.courses) }));
module.exports = { gradeForScore, recordsQuery, loadRecords };
