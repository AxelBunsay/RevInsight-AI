export function toggleDashboardAskAI(isOpen, onOpen, onClose) {
  (isOpen ? onClose : onOpen)();
}

export function closeDashboardAskAIOnEscape(event, onClose) {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  event.preventDefault();
  event.stopImmediatePropagation?.();
  onClose();
  return true;
}