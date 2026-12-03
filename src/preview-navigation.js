import { useEffect, useRef } from 'react';

const controls = 'input, textarea, select, [contenteditable="true"], video, audio';

function scrollsInDirection(target, dialog, direction) {
  for (let element = target; element; element = element.parentElement) {
    if (element instanceof HTMLElement && element.scrollHeight > element.clientHeight + 2
      && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)) {
      // Document readers keep their wheel behavior, even at the end of a page.
      if (element !== dialog) return true;
      return direction < 0 ? element.scrollTop > 1 : element.scrollTop + element.clientHeight < element.scrollHeight - 1;
    }
    if (element === dialog) break;
  }
  return false;
}

export function usePreviewNavigation(dialogRef, navigation, blocked) {
  const gesture = useRef(null);
  const wheel = useRef({ at: 0, amount: 0, switched: false });
  const live = useRef(null);
  live.current = { navigation, blocked };
  const enabled = Boolean(navigation);

  useEffect(() => {
    if (!enabled) return;
    const dialog = dialogRef.current;
    function navigateWithKeyboard(event) {
      const { navigation: current, blocked: inactive } = live.current;
      if (!dialog.open || inactive || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey
        || event.target.closest?.(controls) || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      // A control that becomes disabled, such as the last PDF page arrow, can leave focus on the body.
      if (Array.from(document.querySelectorAll('dialog[open]')).at(-1) !== dialog) return;
      event.preventDefault();
      current.step(event.key === 'ArrowLeft' ? -1 : 1);
    }
    function navigateWithWheel(event) {
      const { navigation: current, blocked: inactive } = live.current;
      if (inactive || event.defaultPrevented || event.ctrlKey || event.metaKey || event.target.closest?.(controls)) return;
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const delta = horizontal ? event.deltaX : event.deltaY;
      const image = event.target.closest?.('.detail-image');
      if (!delta || (!horizontal && !image && scrollsInDirection(event.target, dialog, Math.sign(delta)))) return;
      const direction = delta < 0 ? -1 : 1;
      if (!(direction < 0 ? current.previous : current.next)) return;
      event.preventDefault();
      const now = performance.now();
      const state = wheel.current;
      if (now - state.at > 230) { state.amount = 0; state.switched = false; }
      state.at = now;
      if (state.switched) return;
      if (Math.sign(state.amount) !== direction) state.amount = 0;
      state.amount += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? dialog.clientHeight : 1);
      if (Math.abs(state.amount) >= 38) {
        state.switched = true;
        current.step(direction);
      }
    }
    window.addEventListener('keydown', navigateWithKeyboard);
    dialog.addEventListener('wheel', navigateWithWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', navigateWithKeyboard);
      dialog.removeEventListener('wheel', navigateWithWheel);
    };
  }, [dialogRef, enabled]);

  if (!navigation) return {};
  return {
    onTouchStart(event) {
      gesture.current = null;
      const target = event.target;
      if (blocked || event.touches.length !== 1 || target.closest?.('button, a, ' + controls)) return;
      const touch = event.touches[0];
      gesture.current = { x: touch.clientX, y: touch.clientY };
    },
    onTouchMove(event) {
      if (event.touches.length !== 1) gesture.current = null;
    },
    onTouchEnd(event) {
      const start = gesture.current;
      gesture.current = null;
      if (!start || blocked || event.changedTouches.length !== 1) return;
      const touch = event.changedTouches[0];
      const x = touch.clientX - start.x;
      const y = touch.clientY - start.y;
      if (Math.abs(x) >= 52 && Math.abs(x) > Math.abs(y) * 1.45) navigation.step(x < 0 ? 1 : -1);
    },
    onTouchCancel() {
      gesture.current = null;
    },
  };
}
