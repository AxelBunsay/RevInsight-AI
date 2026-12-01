import { useEffect, useState } from 'react';
import { JobDialog, JobTable } from './MechanicJobTable';
import { getJobActions, getMechanicJobs, getMechanicProfile, performJobAction, updateMechanicAvailability } from './mechanicService';
import { api } from '../services/api';

const queueGroups = [
  { label: 'To inspect / accept', statuses: ['pending', 'assigned', 'awaiting-response', 'confirmed', 'inspection', 'accepted'] },
  { label: 'Quote requests', statuses: ['quote_requested'] },
  { label: 'Waiting approval', statuses: ['waiting-approval'] },
  { label: 'Waiting parts', statuses: ['waiting-parts', 'waiting-for-parts'] },
  { label: 'For quality check', statuses: ['quality-check'] },
  { label: 'Ready for release', statuses: ['ready-for-release'] }
];

export default function MechanicDashboard() {
  const [profile, setProfile] = useState({});
  const [jobs, setJobs] = useState([]);
  const [availableJobs, setAvailableJobs] = useState([]);
  const [stats, setStats] = useState(null);
  const [scheduleEntries, setScheduleEntries] = useState([]);
  const [scheduleDraft, setScheduleDraft] = useState({ startDate: '', endDate: '', returnToWorkDate: '', type: 'leave', reason: '', notes: '' });
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [selectedJob, setSelectedJob] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const refreshJobs = () => getMechanicJobs()
      .then((jobsResult) => {
        if (!active) return;
        setJobs(jobsResult.jobs || []);
        setAvailableJobs(jobsResult.availableJobs || []);
      })
      .catch((loadError) => { if (active) setError(loadError.message || 'Mechanic assignments could not be refreshed.'); });
    Promise.all([getMechanicProfile(), getMechanicJobs(), api.getMechanicSchedule()])
      .then(async ([profileResult, jobsResult, scheduleResult]) => {
        const statsResult = await api.getMechanicStats(profileResult.mechanic.id);
        if (!active) return;
        setProfile(profileResult.mechanic || {});
        setJobs(jobsResult.jobs || []);
        setAvailableJobs(jobsResult.availableJobs || []);
        setScheduleEntries(scheduleResult.entries || []);
        setStats(statsResult);
      })
      .catch((loadError) => { if (active) setError(loadError.message || 'Dashboard could not be loaded.'); });
    const refresh = window.setInterval(refreshJobs, 30000);
    return () => { active = false; window.clearInterval(refresh); };
  }, []);

  const changeAvailability = async (availabilityStatus) => {
    setError('');
    try {
      const result = await updateMechanicAvailability(availabilityStatus, profile);
      setProfile(result.mechanic || { ...profile, availabilityStatus });
    } catch (updateError) { setError(updateError.message || 'Availability could not be updated.'); }
  };

  const submitScheduleRequest = async (event) => {
    event.preventDefault();
    setError('');
    setScheduleSaving(true);
    try {
      const { entry } = await api.createMechanicSchedule(scheduleDraft);
      setScheduleEntries((entries) => [...entries, entry].sort((left, right) => new Date(left.startDate) - new Date(right.startDate)));
      setScheduleDraft({ startDate: '', endDate: '', returnToWorkDate: '', type: 'leave', reason: '', notes: '' });
    } catch (scheduleError) {
      setError(scheduleError.message || 'Schedule request could not be submitted.');
    } finally {
      setScheduleSaving(false);
    }
  };

  const updateAttendance = async (job, action) => {
    let details = {};
    if (action === 'unavailable') {
      const reason = window.prompt('Why are you unavailable for this assignment?') || '';
      if (reason.trim().length < 3) return;
      details = { reason: reason.trim() };
    }
    setBusy(true);
    setError('');
    try {
      const response = await api.updateServiceAttendance(job._id, action, details);
      setJobs((current) => current.map((item) => item._id === job._id ? { ...item, ...response.serviceRequest } : item));
    } catch (attendanceError) {
      setError(attendanceError.message || 'Attendance could not be updated.');
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (job, action, details) => {
    setBusy(true);
    setError('');
    try {
      const result = await performJobAction(job, action, details);
      if (action === 'quote') {
        setJobs((currentJobs) => currentJobs.filter((currentJob) => (currentJob._id || currentJob.id) !== (job._id || job.id)));
      } else if (result.serviceRequest) {
        const updatedJob = result.serviceRequest;
        setAvailableJobs((currentJobs) => currentJobs.filter((currentJob) => (currentJob._id || currentJob.id) !== (updatedJob._id || updatedJob.id)));
        setJobs((currentJobs) => currentJobs.some((currentJob) => (currentJob._id || currentJob.id) === (updatedJob._id || updatedJob.id)) ? currentJobs.map((currentJob) =>
          (currentJob._id || currentJob.id) === (updatedJob._id || updatedJob.id)
            ? { ...currentJob, ...updatedJob }
            : currentJob
        ) : [...currentJobs, { ...job, ...updatedJob }]);
      }
      try {
        setStats(await api.getMechanicStats(profile.id));
      } catch {
        setError('The job was updated. Reload to refresh your earnings.');
      }
      setSelectedJob(null);
    }
    catch (actionError) { setError(actionError.message || 'Job could not be updated.'); }
    finally { setBusy(false); }
  };

  const pending = jobs.filter((job) => ['pending', 'assigned', 'awaiting-response', 'confirmed'].includes(job.status)).length;
  const inProgress = jobs.filter((job) => job.status === 'in-progress').length;
  const completed = jobs.filter((job) => job.status === 'completed').length;
  const overdue = jobs.filter((job) => job.overdue && job.status !== 'completed').length;
  const activeJobs = jobs.filter((job) => !['completed', 'declined'].includes(job.status)).slice(0, 6);
  const upcomingJobs = jobs.filter((job) => (job.scheduledDate || job.workSchedule?.proposedDate || job.workSchedule?.confirmedDate)
      && ['assigned', 'confirmed', 'accepted'].includes(job.status))
    .sort((left, right) => new Date(left.workSchedule?.proposedDate || left.workSchedule?.confirmedDate || left.scheduledDate)
      - new Date(right.workSchedule?.proposedDate || right.workSchedule?.confirmedDate || right.scheduledDate));
  const manilaDate = (value) => value ? new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(new Date(value)) : '';
  const todayManila = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

  return <>
    {error && !selectedJob && <p className="mechanic-alert" role="alert">{error}</p>}
    <div className="mechanic-dashboard-grid">
      <section className="mechanic-panel workload-panel"><div className="mechanic-panel-heading"><h2>Today’s workload</h2></div><div className="mechanic-workload-stats"><div><strong>{pending}</strong><span>Pending</span></div><div><strong>{inProgress}</strong><span>In progress</span></div><div><strong>{completed}</strong><span>Completed</span></div></div><p>Earnings from completed jobs: <strong>{Number(stats?.totalEarnings || 0).toLocaleString('en-PH', { style: 'currency', currency: 'PHP' })}</strong></p></section>
      <section className="mechanic-panel availability-panel"><div className="mechanic-panel-heading"><h2>Availability</h2></div><label className="visually-hidden" htmlFor="mechanic-availability">Availability status</label><select id="mechanic-availability" value={profile.availabilityStatus || 'available'} onChange={(event) => changeAvailability(event.target.value)}><option value="available">Available</option><option value="busy">Busy</option><option value="on-leave">On leave</option></select><p>Specialization: {profile.specialization || 'General service'} · {activeJobs.length} active jobs</p></section>
    </div>
    <section className="mechanic-panel mechanic-upcoming-schedule">
      <div className="mechanic-panel-heading"><h2>Upcoming schedule</h2></div>
      <form className="mechanic-schedule-form" onSubmit={submitScheduleRequest}>
        <label>Type<select value={scheduleDraft.type} onChange={(event) => setScheduleDraft({ ...scheduleDraft, type: event.target.value })}><option value="leave">Leave request</option><option value="day-off">Day off</option><option value="unavailable">Unavailable</option></select></label>
        <label>From<input type="date" required value={scheduleDraft.startDate} onChange={(event) => setScheduleDraft({ ...scheduleDraft, startDate: event.target.value, endDate: scheduleDraft.endDate || event.target.value })} /></label>
        <label>Through<input type="date" required min={scheduleDraft.startDate || undefined} value={scheduleDraft.endDate} onChange={(event) => setScheduleDraft({ ...scheduleDraft, endDate: event.target.value })} /></label>
        <label>Return to work<input type="date" min={scheduleDraft.endDate || scheduleDraft.startDate || undefined} value={scheduleDraft.returnToWorkDate} onChange={(event) => setScheduleDraft({ ...scheduleDraft, returnToWorkDate: event.target.value })} /></label>
        <label className="mechanic-schedule-reason">Reason or notes<input maxLength="500" value={scheduleDraft.reason} onChange={(event) => setScheduleDraft({ ...scheduleDraft, reason: event.target.value })} /></label>
        <button className="button-secondary" type="submit" disabled={scheduleSaving || !scheduleDraft.startDate}>{scheduleSaving ? 'Submitting...' : 'Request time off'}</button>
      </form>
      <div className="mechanic-schedule-list">
        {scheduleEntries.length === 0 && upcomingJobs.length === 0 ? <p className="mechanic-empty-state">No upcoming schedule entries.</p> : null}
        {scheduleEntries.map((entry) => <div className="mechanic-schedule-row" key={entry._id}><div><strong>{entry.type.replaceAll('-', ' ')}</strong><span>{manilaDate(entry.startDate)}{manilaDate(entry.endDate) !== manilaDate(entry.startDate) ? ` - ${manilaDate(entry.endDate)}` : ''}{entry.returnToWorkDate ? ` · Return ${manilaDate(entry.returnToWorkDate)}` : ''}</span>{entry.reason && <small>{entry.reason}</small>}</div><span className={`mechanic-attendance-status is-${entry.status}`}>{entry.status}</span></div>)}
        {upcomingJobs.map((job) => {
          const attendance = job.attendance || {};
          const workSchedule = job.workSchedule || {};
          const status = attendance.confirmationStatus || 'unconfirmed';
          const scheduleDate = workSchedule.status === 'pending-review'
            ? workSchedule.proposedDate
            : workSchedule.confirmedDate || job.scheduledDate;
          const scheduleTime = workSchedule.status === 'pending-review'
            ? workSchedule.proposedStartTime
            : workSchedule.confirmedStartTime || job.startTime;
          const isToday = !['pending-review', 'needs-admin-attention'].includes(workSchedule.status) && scheduleDate
            && new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(scheduleDate)) === todayManila;
          const label = attendance.checkInAlertedAt && !attendance.checkedInAt ? 'Needs Admin Attention' : status === 'confirmed' ? 'Confirmed' : 'Unconfirmed';
          const scheduleStatus = workSchedule.status === 'pending-review'
            ? 'Proposed · Pending Admin confirmation'
            : workSchedule.status === 'needs-admin-attention' ? 'Needs Admin Attention'
              : workSchedule.status === 'confirmed' ? 'Work schedule confirmed' : label;
          return <div className="mechanic-schedule-row" key={job._id}><div><strong>{job.serviceType}</strong><span>{manilaDate(scheduleDate)} · {scheduleTime || 'Time to be confirmed'}</span><small>{scheduleStatus}{attendance.checkedInAt ? ` · Checked in ${new Date(attendance.checkedInAt).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' })}` : ''}</small></div><div className="mechanic-attendance-actions">{!attendance.confirmedAt && workSchedule.status !== 'needs-admin-attention' && <button className="button-secondary" type="button" disabled={busy} onClick={() => updateAttendance(job, 'confirm')}>Confirm assignment</button>}{isToday && !attendance.checkedInAt && <button className="button-secondary" type="button" disabled={busy} onClick={() => updateAttendance(job, 'check-in')}>Check in</button>}{status !== 'reported-unavailable' && !attendance.checkedInAt && <button className="button-secondary danger" type="button" disabled={busy} onClick={() => updateAttendance(job, 'unavailable')}>Report unavailable</button>}</div></div>;
        })}
      </div>
    </section>
    <section className="mechanic-panel queue-panel"><div className="mechanic-panel-heading"><h2>My queue</h2></div><div className="mechanic-queue-grid">{queueGroups.map((group) => <div className="mechanic-queue-tile" key={group.label}><strong>{jobs.filter((job) => group.statuses.includes(job.status)).length}</strong><span>{group.label}</span></div>)}<div className="mechanic-queue-tile overdue-tile"><strong>{overdue}</strong><span>Overdue</span></div></div></section>
    <section className="mechanic-panel active-jobs-panel"><div className="mechanic-panel-heading"><h2>My active jobs</h2></div><JobTable jobs={activeJobs} onSelect={setSelectedJob} emptyMessage="No active jobs right now." /></section>
    {availableJobs.length > 0 && <section className="mechanic-panel"><div className="mechanic-panel-heading"><h2>Available jobs</h2></div><JobTable jobs={availableJobs} onSelect={setSelectedJob} /></section>}
    <JobDialog job={selectedJob} onClose={() => setSelectedJob(null)} actions={selectedJob ? getJobActions(selectedJob) : []} onAction={runAction} busy={busy} error={selectedJob ? error : ''} />
  </>;
}
