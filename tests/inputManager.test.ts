import { describe, expect, it, vi } from 'vitest';
import {
  GAMEPAD_PROCEDURAL_ESCAPE_BUTTON,
  gamepadMenuEdge,
  gamepadProceduralEscapePressed,
  isFlashlightKey,
  isNextDreamKey,
  requestPointerLockIfSupported,
} from '../src/input/InputManager';

describe('pointer lock compatibility', () => {
  it('does nothing when a touch browser does not implement Pointer Lock', () => {
    expect(() => requestPointerLockIfSupported({})).not.toThrow();
  });

  it('absorbs synchronous policy failures and rejected requests', async () => {
    const syncFailure = {
      requestPointerLock: vi.fn(() => {
        throw new Error('not allowed');
      }),
    };
    expect(() => requestPointerLockIfSupported(syncFailure)).not.toThrow();

    const asyncFailure = {
      requestPointerLock: vi.fn(() => Promise.reject(new Error('denied'))),
    };
    requestPointerLockIfSupported(asyncFailure);
    await Promise.resolve();

    expect(syncFailure.requestPointerLock).toHaveBeenCalledOnce();
    expect(asyncFailure.requestPointerLock).toHaveBeenCalledOnce();
  });
});

describe('next dream keyboard shortcut', () => {
  it('accepts a fresh R press and rejects repeats or unrelated keys', () => {
    expect(isNextDreamKey({ code: 'KeyR', repeat: false })).toBe(true);
    expect(isNextDreamKey({ code: 'KeyR', repeat: true })).toBe(false);
    expect(isNextDreamKey({ code: 'Space', repeat: false })).toBe(false);
  });
});

describe('gamepad menu edge', () => {
  it('triggers on the press and stays quiet while the button is held', () => {
    const pressed = gamepadMenuEdge(true, false);
    expect(pressed).toEqual({ triggered: true, held: true });
    expect(gamepadMenuEdge(true, pressed.held)).toEqual({ triggered: false, held: true });
    expect(gamepadMenuEdge(false, true)).toEqual({ triggered: false, held: false });
  });
});

describe('gamepad procedural escape', () => {
  it('uses the left bumper and stays quiet while that button is held', () => {
    expect(GAMEPAD_PROCEDURAL_ESCAPE_BUTTON).toBe(4);
    const buttons = Array.from({ length: 10 }, () => ({ pressed: false }));
    buttons[GAMEPAD_PROCEDURAL_ESCAPE_BUTTON] = { pressed: true };

    const pressed = gamepadProceduralEscapePressed(buttons, false);
    expect(pressed).toEqual({ triggered: true, held: true });
    expect(gamepadProceduralEscapePressed(buttons, pressed.held)).toEqual({
      triggered: false,
      held: true,
    });

    buttons[GAMEPAD_PROCEDURAL_ESCAPE_BUTTON] = { pressed: false };
    buttons[3] = { pressed: true };
    expect(gamepadProceduralEscapePressed(buttons, false)).toEqual({
      triggered: false,
      held: false,
    });
  });
});

describe('flashlight keyboard shortcut', () => {
  it('accepts a fresh F press and rejects repeats or unrelated keys', () => {
    expect(isFlashlightKey({ code: 'KeyF', repeat: false })).toBe(true);
    expect(isFlashlightKey({ code: 'KeyF', repeat: true })).toBe(false);
    expect(isFlashlightKey({ code: 'KeyR', repeat: false })).toBe(false);
  });
});
