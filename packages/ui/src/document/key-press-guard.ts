// A key that was already down when a dialog or screen appeared must not press its buttons: the Enter that ran New would
// otherwise press one as soon as it repeats, and Space when it is let go. Only a press that starts here counts.
import { useRef, type KeyboardEvent } from 'react';

export function useKeyPressGuard() {
  const spacePressed = useRef(false);
  return {
    onKeyDown(event: KeyboardEvent<HTMLElement>): void {
      if ((event.key !== 'Enter' && event.key !== ' ') || !(event.target instanceof HTMLButtonElement)) {
        return;
      }
      if (event.repeat) {
        event.preventDefault();
      } else if (event.key === ' ') {
        spacePressed.current = true;
      }
    },
    onKeyUp(event: KeyboardEvent<HTMLElement>): void {
      if (event.key === ' ') {
        if (!spacePressed.current) {
          event.preventDefault(); // the release is what clicks a button
        }
        spacePressed.current = false;
      }
    },
  };
}
