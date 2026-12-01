import AdminAuditHistory from "../components/AdminAuditHistory";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { adminApi as api } from "../services/adminApi";
import { AdminDialog, AdminPageFrame } from "./ManagementPageComponents";
import ServiceMaterialsPanel from "../../components/ServiceMaterialsPanel";

function ServiceRequests() {
  const location = useLocation();
  const [queueView, setQueueView] = useState('waiting');
  const [requests, setRequests] = useState([]);
  const [mechanics, setMechanics] = useState([]);
  const [scheduleEntries, setScheduleEntries] = useState([]);
  const [replacementOptions, setReplacementOptions] = useState({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [savingId, setSavingId] = useState("");
  const [historyRequestId, setHistoryRequestId] = useState(null);
  const [transitionDraft, setTransitionDraft] = useState(null);
  const [transitionReason, setTransitionReason] = useState("");
  const [transitionRefund, setTransitionRefund] = useState("");
  const [reassignment, setReassignment] = useState({});
  const [reassignmentConfirmation, setReassignmentConfirmation] = useState(null);
  const [rescheduleDrafts, setRescheduleDrafts] = useState({});
  const [scheduleReviewReasons, setScheduleReviewReasons] = useState({});
  const focusedRequestId = useRef("");

  const loadRequests = () =>
    Promise.all([api.getAdminServiceRequests(), api.getMechanics(), api.getMechanicScheduleEntries()]).then(
      ([requestResponse, mechanicResponse, scheduleResponse]) => {
        setRequests((requestResponse.requests || []).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)
          || String(a._id).localeCompare(String(b._id))));
        setScheduleEntries(scheduleResponse.entries || []);
        setMechanics(
          (mechanicResponse.mechanics || mechanicResponse.data || []).filter(
            (mechanic) => mechanic.isActive !== false,
          ),
        );
      },
    );

  useEffect(() => {
    const refreshRequests = () => loadRequests()
      .catch((loadError) =>
        setError(loadError.message || "Failed to load service requests"),
      );
    refreshRequests().finally(() => setIsLoading(false));
    const refresh = window.setInterval(refreshRequests, 30000);
    return () => window.clearInterval(refresh);
  }, []);

  useEffect(() => {
    const requestId = new URLSearchParams(location.search).get('requestId');
    if (!requestId || isLoading || focusedRequestId.current === requestId) return;
    const requestElement = document.getElementById(`service-request-${requestId}`);
    if (!requestElement) return;
    focusedRequestId.current = requestId;
    requestElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [location.search, isLoading, requests]);

  const confirmAssignment = async (requestId, mechanicId) => {
    if (!mechanicId) return;
    setSavingId(requestId);
    setError("");
    try {
      await api.confirmServiceRequest(requestId, mechanicId);
      await loadRequests();
    } catch (saveError) {
      setError(saveError.message || "Failed to confirm assignment");
    } finally {
      setSavingId("");
    }
  };

  const reassignRequest = async (request, draft) => {
    if (!draft.mechanicId || !draft.reason?.trim()) return;
    setSavingId(request._id);
    setError("");
    try {
      await api.reassignServiceRequest(request._id, draft.mechanicId, draft.reason.trim(), Number(request.assignmentVersion || 0));
      setReassignment((current) => ({ ...current, [request._id]: {} }));
      await loadRequests();
      return true;
    } catch (saveError) {
      setError(saveError.message || "Service request could not be reassigned");
      return false;
    } finally {
      setSavingId("");
    }
  };

  const loadReplacementOptions = async (request) => {
    setSavingId(request._id);
    setError("");
    try {
      const response = await api.getServiceReplacementMechanics(request._id);
      setReplacementOptions((current) => ({ ...current, [request._id]: response.mechanics || [] }));
    } catch (loadError) {
      setError(loadError.message || "Replacement mechanics could not be loaded");
    } finally {
      setSavingId("");
    }
  };

  const offerReschedule = async (request) => {
    const draft = rescheduleDrafts[request._id] || {};
    if (!draft.scheduledDate || !draft.startTime) return;
    setSavingId(request._id);
    setError("");
    try {
      await api.proposeServiceReschedule(request._id, draft.scheduledDate, draft.startTime);
      await loadRequests();
    } catch (saveError) {
      setError(saveError.message || "Reschedule offer could not be sent");
    } finally {
      setSavingId("");
    }
  };

  const reviewWorkSchedule = async (request, action) => {
    const reason = scheduleReviewReasons[request._id] || '';
    if (action !== 'confirm' && reason.trim().length < 3) return;
    setSavingId(request._id);
    setError('');
    try {
      await api.reviewServiceWorkSchedule(request._id, action, reason.trim());
      setScheduleReviewReasons((current) => ({ ...current, [request._id]: '' }));
      await loadRequests();
    } catch (saveError) {
      setError(saveError.message || 'Work schedule review could not be saved.');
    } finally {
      setSavingId('');
    }
  };

  const confirmAttendance = async (request) => {
    setSavingId(request._id);
    setError("");
    try {
      await api.confirmServiceAttendance(request._id);
      await loadRequests();
    } catch (saveError) {
      setError(saveError.message || "Attendance could not be confirmed");
    } finally {
      setSavingId("");
    }
  };

  const updateServiceMaterials = (requestId, updatedRequest) => {
    setRequests((current) => current.map((request) => request._id === requestId
      ? { ...request, ...updatedRequest, user: request.user, mechanic: request.mechanic }
      : request));
  };

  const updateStatus = async (request, status, details = {}) => {
    const requiresRefund = ["cancelled", "declined"].includes(status)
      && ["Confirmed", "Paid at shop"].includes(request.paymentStatus);
    const requiresReason = request.status === "in-progress" && status === "cancelled";
    if (requiresRefund || requiresReason) {
      setTransitionDraft({ request, status, requiresRefund, requiresReason });
      setTransitionReason("");
      setTransitionRefund("");
      return;
    }
    await saveStatus(request, status, details);
  };

  const saveStatus = async (request, status, details = {}) => {
    setSavingId(request._id);
    setError("");
    try {
      await api.updateAdminServiceRequestStatus(request._id, status, details);
      await loadRequests();
      return true;
    } catch (saveError) {
      setError(saveError.message || "Failed to update service request status");
      return false;
    } finally {
      setSavingId("");
    }
  };

  const markPaidAtShop = async (request) => {
    setSavingId(request._id);
    setError("");
    try {
      if (request.queueKey && request.paymentMethod === 'Cash') await api.collectServiceDeposit(request._id);
      else await api.markServicePaidAtShop(request._id);
      await loadRequests();
    } catch (saveError) {
      setError(saveError.message || "Failed to update service request payment");
    } finally {
      setSavingId("");
    }
  };

  const statusGroups = {
    waiting: ['pending','assigned','accepted','confirmed'],
    'in-progress': ['in-progress'], completed: ['completed'], cancelled: ['declined','cancelled']
  };
  const visibleRequests = requests.filter(request => statusGroups[queueView].includes(request.status));
  const hasScheduleConflict = (request) => {
    if (!request.scheduledDate) return false;
    const mechanicId = String(request.mechanic?._id || request.mechanic || request.mechanicId?._id || request.mechanicId || '');
    const targetDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(request.scheduledDate));
    return scheduleEntries.some((entry) => {
      const entryMechanicId = String(entry.mechanicId?._id || entry.mechanicId || '');
      const start = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(entry.startDate));
      const end = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(entry.endDate));
      return mechanicId === entryMechanicId && ['pending', 'approved'].includes(entry.status) && targetDate >= start && targetDate <= end;
    });
  };
  const isMechanicUnavailable = (request) => ['busy', 'on-leave'].includes(request.mechanic?.availabilityStatus);

  return (
    <AdminPageFrame>
      <section className="admin-management-section">
        <div className="mechanics-container">
          {error && (
            <p className="dashboard-error" role="alert">
              {error}
            </p>
          )}
          <div className="mechanics-header">
            <h2>Service queue</h2>
            <label>Show requests <select value={queueView} onChange={e => setQueueView(e.target.value)}><option value="waiting">Waiting / assigned</option><option value="in-progress">In progress</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></label>
          </div>
          {isLoading ? (
            <p>Loading service requests...</p>
          ) : !visibleRequests.length ? (
            <p>No service requests found.</p>
          ) : (
            visibleRequests.map((request) => (
              <article className="mechanic-card" id={`service-request-${request._id}`} key={request._id}>
                <div className="mechanic-header-row">
                  <div>
                    <small>Service reference: {request.code || `SRV-${String(request._id).slice(-6).toUpperCase()}`}</small>
                    <div className="mechanic-name">
                      {request.serviceType.replaceAll("-", " ")}
                    </div>
                    <div className="mechanic-email">
                      {request.user
                        ? `${request.user.firstName || ""} ${request.user.lastName || ""}`.trim()
                        : request.walkInId ? "Walk-in Guest" : "Customer"}
                    </div>
                    <p>Assigned mechanic: {request.mechanic
                      ? `${request.mechanic.firstName || ""} ${request.mechanic.lastName || ""}`.trim() || "Mechanic"
                      : "Unassigned"}</p>
                    <p>{request.description}</p>
                    <small>
                      {request.scheduledDate
                        ? `Legacy requested schedule ${new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeZone: "Asia/Manila" }).format(new Date(request.scheduledDate))} · not guaranteed`
                        : "Service queue · FIFO by request time"}{" "}
                      · Customer price: ₱
                      {Number(request.estimatedPrice || 0).toLocaleString(
                        "en-PH",
                      )}{" "}
                      · Labor fee: ₱{Number(request.laborFee || 0).toLocaleString("en-PH", {
                        minimumFractionDigits: 2,
                      })} · Payment: {request.paymentMethod === 'Cash' && request.paymentStatus === 'Payment Pending' ? 'Pending cash payment' : request.paymentStatus || 'Payment Pending'}
                      {request.queueKey && request.paymentStatus === 'Payment Pending' && request.paymentDueAt && ' - due ' + new Date(request.paymentDueAt).toLocaleString('en-PH')}
                    </small>
                    {request.refundDecision && <small>Refund decision: {request.refundDecision}</small>}
                    {request.scheduledDate && ['assigned', 'confirmed', 'accepted'].includes(request.status) && request.attendance?.confirmationStatus !== 'confirmed' && <p className="service-attendance-warning" role="status">{request.attendance?.confirmationStatus === 'reported-unavailable' ? 'Mechanic reported unavailable' : request.attendance?.checkInAlertedAt ? 'Needs Admin Attention: no day-of check-in' : 'Unconfirmed assignment'} · review and reassign or contact the customer.</p>}
                    {hasScheduleConflict(request) && <p className="service-attendance-warning" role="status">Assigned mechanic has a pending or approved schedule exception on this service date.</p>}
                    {isMechanicUnavailable(request) && <p className="service-attendance-warning" role="status">Assigned mechanic is currently {request.mechanic.availabilityStatus === 'on-leave' ? 'on leave' : 'busy'}; Admin review is required.</p>}
                    {request.scheduleChange?.status === 'pending' && <p className="service-attendance-warning" role="status">Reschedule offer is pending customer confirmation.</p>}
                    {request.workSchedule?.status === 'needs-admin-attention' && <p className="service-attendance-warning" role="status">The confirmed work schedule conflicts with the assigned mechanic’s approved availability. Needs Admin Attention; no replacement or new time has been promised.</p>}
                    {request.workSchedule?.status === 'pending-review' && <section className="service-work-schedule-review" aria-label={`Schedule review for ${request.serviceType}`}>
                      <strong>Work schedule needs review</strong>
                      <p>Proposed {new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(new Date(request.workSchedule.proposedDate))} at {request.workSchedule.proposedStartTime} · internal schedule, not yet confirmed to the customer.</p>
                      <label>Reason for rejection or requested changes
                        <input maxLength="300" value={scheduleReviewReasons[request._id] || ''} onChange={(event) => setScheduleReviewReasons((current) => ({ ...current, [request._id]: event.target.value }))} />
                      </label>
                      <div className="service-work-schedule-review__actions">
                        <button className="btn-small btn-edit" type="button" disabled={savingId === request._id} onClick={() => reviewWorkSchedule(request, 'confirm')}>Confirm schedule</button>
                        <button className="btn-small" type="button" disabled={savingId === request._id || (scheduleReviewReasons[request._id] || '').trim().length < 3} onClick={() => reviewWorkSchedule(request, 'request-changes')}>Request different schedule</button>
                        <button className="btn-small" type="button" disabled={savingId === request._id || (scheduleReviewReasons[request._id] || '').trim().length < 3} onClick={() => reviewWorkSchedule(request, 'reject')}>Reject proposal</button>
                      </div>
                    </section>}
                    {request.workSchedule?.status === 'confirmed' && request.workSchedule.confirmedDate && <p className="service-work-schedule-confirmed">Confirmed work schedule: {new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(new Date(request.workSchedule.confirmedDate))} at {request.workSchedule.confirmedStartTime}</p>}
                  </div>
                  <span className={`status-badge status-${request.status}`}>
                    {request.status === 'pending' ? 'Waiting in queue' : request.status === 'assigned' ? 'Assigned to mechanic' : request.status.replaceAll("-", " ")}
                  </span>
                </div>
                <button type="button" className="btn-small" onClick={() => setHistoryRequestId(request._id)}>View change history</button>
                <ServiceMaterialsPanel
                  key={`${request._id}:${JSON.stringify(request.usedMaterials || [])}`}
                  serviceRequest={request}
                  editable={['in-progress', 'completed', 'cancelled'].includes(request.status)}
                  loadInventory={api.getServiceMaterialInventory}
                  saveMaterials={api.saveServiceMaterials}
                  onSaved={(updatedRequest) => updateServiceMaterials(request._id, updatedRequest)}
                />
                <div className="mechanic-actions">
                  <select
                    aria-label={`Assign mechanic for ${request.serviceType}`}
                    value={request.mechanic?._id || request.mechanic || request.mechanicId?._id || request.mechanicId || ""}
                    disabled={savingId === request._id || request.status !== "pending"}
                    onChange={(event) =>
                      confirmAssignment(request._id, event.target.value)
                    }
                  >
                    <option value="">Assign mechanic</option>
                    {mechanics.map((mechanic) => (
                      <option
                        key={mechanic.id || mechanic._id}
                        value={mechanic.id || mechanic._id}
                        disabled={['busy','on-leave'].includes(mechanic.availabilityStatus)}
                      >
                        {mechanic.firstName} {mechanic.lastName} ? {({ busy: "Busy", "on-leave": "On leave" })[mechanic.availabilityStatus] || "Available"}{mechanic.username ? ` (@${mechanic.username})` : ""}
                      </option>
                    ))}
                  </select>
                  {['assigned', 'confirmed', 'accepted'].includes(request.status) && <>
                    <button className="btn-small" type="button" disabled={savingId === request._id} onClick={() => loadReplacementOptions(request)}>View qualified replacements</button>
                    <select aria-label={`Replacement mechanic for ${request.serviceType}`} value={reassignment[request._id]?.mechanicId || ""} disabled={savingId === request._id} onChange={(event) => setReassignment((current) => ({ ...current, [request._id]: { ...current[request._id], mechanicId: event.target.value } }))}>
                      <option value="">Choose replacement</option>
                      {(replacementOptions[request._id] || []).map((mechanic) => <option key={mechanic.id} value={mechanic.id}>{mechanic.firstName} {mechanic.lastName} · {mechanic.specialization}</option>)}
                    </select>
                    {replacementOptions[request._id]?.length === 0 && <small>No qualified replacement available for this request.</small>}
                    <input aria-label={`Reassignment reason for ${request.serviceType}`} placeholder="Reason for reassignment" maxLength="300" value={reassignment[request._id]?.reason || ""} onChange={(event) => setReassignment((current) => ({ ...current, [request._id]: { ...current[request._id], reason: event.target.value } }))} />
                    <button className="btn-small btn-edit" type="button" disabled={savingId === request._id || !reassignment[request._id]?.mechanicId || (reassignment[request._id]?.reason || "").trim().length < 3} onClick={() => {
                      const draft = reassignment[request._id] || {};
                      const replacement = (replacementOptions[request._id] || []).find((item) => item.id === draft.mechanicId);
                      if (replacement) setReassignmentConfirmation({ request, replacement, draft });
                    }}>Reassign Mechanic</button>
                    {request.scheduledDate && <><input aria-label={`Proposed date for ${request.serviceType}`} type="date" value={rescheduleDrafts[request._id]?.scheduledDate || ""} onChange={(event) => setRescheduleDrafts((current) => ({ ...current, [request._id]: { ...current[request._id], scheduledDate: event.target.value } }))} /><input aria-label={`Proposed time for ${request.serviceType}`} type="time" value={rescheduleDrafts[request._id]?.startTime || ""} onChange={(event) => setRescheduleDrafts((current) => ({ ...current, [request._id]: { ...current[request._id], startTime: event.target.value } }))} /><button className="btn-small" type="button" disabled={savingId === request._id || !rescheduleDrafts[request._id]?.scheduledDate || !rescheduleDrafts[request._id]?.startTime} onClick={() => offerReschedule(request)}>Offer reschedule</button></>}
                  </>}
                  {request.scheduledDate && request.attendance?.confirmationStatus !== 'confirmed' && <button className="btn-small" type="button" disabled={savingId === request._id} onClick={() => confirmAttendance(request)}>Confirm attendance</button>}
                  <select
                    aria-label={`Update status for ${request.serviceType}`}
                    value={request.status}
                    disabled={savingId === request._id}
                    onChange={(event) =>
                      updateStatus(request, event.target.value)
                    }
                  >
                    <option value="pending">Pending</option>
                    <option value="assigned">Assigned</option>
                    <option value="confirmed">Confirmed</option>
                    <option value="accepted">Accepted</option>
                    <option value="in-progress">In progress</option>
                    <option value="completed" disabled>Completed</option>
                    <option value="declined">Declined</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                  {!request.walkInId && (!request.queueKey || request.paymentMethod === "Cash") && request.paymentStatus === "Payment Pending"
                    && !["completed", "declined", "cancelled"].includes(request.status)
                    && (
                      <button
                        className="btn-small btn-edit"
                        type="button"
                        disabled={savingId === request._id}
                        onClick={() => markPaidAtShop(request)}
                      >
                        {request.queueKey && request.paymentMethod === 'Cash' ? 'Record cash deposit received ? PHP ' + request.downPaymentAmount : 'Mark paid at shop'}
                      </button>
                    )}
                </div>
              </article>
            ))
          )}
        </div>
      </section>
      {historyRequestId && <AdminDialog title="Service change history" onClose={() => setHistoryRequestId(null)}>
        <AdminAuditHistory key={historyRequestId} recordType="service" recordId={historyRequestId} />
      </AdminDialog>}
      {reassignmentConfirmation && <AdminDialog
        title="Confirm mechanic reassignment"
        onClose={() => setReassignmentConfirmation(null)}
        footer={<div className="admin-dialog-actions">
          <button className="btn-small" type="button" onClick={() => setReassignmentConfirmation(null)}>Cancel</button>
          <button className="btn-small btn-edit" type="button" disabled={savingId === reassignmentConfirmation.request._id} onClick={async () => {
            const saved = await reassignRequest(reassignmentConfirmation.request, reassignmentConfirmation.draft);
            if (saved) setReassignmentConfirmation(null);
          }}>{savingId === reassignmentConfirmation.request._id ? "Reassigning..." : "Confirm reassignment"}</button>
        </div>}
      >
        <p>Reassign service {reassignmentConfirmation.request.code || reassignmentConfirmation.request._id} to {reassignmentConfirmation.replacement.firstName} {reassignmentConfirmation.replacement.lastName}?</p>
        <p>The existing service date, price, payment status, and accepted quotation will remain unchanged.</p>
        <p>Reason: {reassignmentConfirmation.draft.reason.trim()}</p>
      </AdminDialog>}
      {transitionDraft && (
        <AdminDialog
          title={transitionDraft.status === "declined" ? "Decline service request" : "Cancel service request"}
          onClose={() => setTransitionDraft(null)}
          footer={<div className="admin-dialog-actions">
            <button className="btn-small" type="button" onClick={() => setTransitionDraft(null)}>Cancel</button>
            <button
              className="btn-small btn-delete"
              type="submit"
              form="service-request-transition-form"
              disabled={savingId === transitionDraft.request._id
                || (transitionDraft.requiresRefund && !transitionRefund)
                || (transitionDraft.requiresReason && transitionReason.trim().length < 3)}
            >{savingId === transitionDraft.request._id ? "Saving..." : "Save"}</button>
          </div>}
        >
          <form
            id="service-request-transition-form"
            className="admin-dialog-form"
            onSubmit={async (event) => {
              event.preventDefault();
              const saved = await saveStatus(transitionDraft.request, transitionDraft.status, {
                reason: transitionReason,
                refundDecision: transitionRefund
              });
              if (saved) setTransitionDraft(null);
            }}
          >
            {transitionDraft.requiresReason && (
              <label>
                Cancellation reason
                <textarea minLength="3" maxLength="300" required value={transitionReason} onChange={(event) => setTransitionReason(event.target.value)} />
              </label>
            )}
            {transitionDraft.requiresRefund && (
              <fieldset className="reservation-refund-choice">
                <legend>Service payment decision</legend>
                <label><input type="radio" name="service-refund-decision" value="refunded" checked={transitionRefund === "refunded"} onChange={(event) => setTransitionRefund(event.target.value)} /> Refund</label>
                <label><input type="radio" name="service-refund-decision" value="forfeited" checked={transitionRefund === "forfeited"} onChange={(event) => setTransitionRefund(event.target.value)} /> Forfeit</label>
              </fieldset>
            )}
          </form>
        </AdminDialog>
      )}
    </AdminPageFrame>
  );
}

export default ServiceRequests;
