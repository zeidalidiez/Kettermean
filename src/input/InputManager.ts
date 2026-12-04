import { PLAYER } from '../config';
import type { InputFrame } from '../types';

interface StickState {
  x: number;
  y: number;
  active: boolean;
  pointerId: number | null;
}

interface PointerLockTarget {
  requestPointerLock?: () => Promise<void> | void;
}

/** The next-dream shortcut is edge-triggered so holding R cannot skip rooms. */
export function isNextDreamKey(
  event: Pick<KeyboardEvent, 'code' | 'repeat'>,
): boolean {
  return event.code === 'KeyR' && !event.repeat;
}

/** Flashlight toggling is also edge-triggered so key-repeat cannot strobe it. */
export function isFlashlightKey(
  event: Pick<KeyboardEvent, 'code' | 'repeat'>,
): boolean {
  return event.code === 'KeyF' && !event.repeat;
}

/** Menu/Start is edge-triggered so holding the button cannot toggle pause twice. */
export function gamepadMenuEdge(
  pressed: boolean,
  previouslyHeld: boolean,
): { triggered: boolean; held: boolean } {
  return {
    triggered: pressed && !previouslyHeld,
    held: pressed,
  };
}

/**
 * Standard mapping button 4, the left bumper. Face buttons and Menu are
 * already assigned; this shoulder matches keyboard O.
 */
export const GAMEPAD_PROCEDURAL_ESCAPE_BUTTON = 4;

/** Left bumper is edge-triggered so holding it cannot skip extra rooms. */
export function gamepadProceduralEscapePressed(
  buttons: ArrayLike<{ pressed?: boolean } | null | undefined> | undefined,
  previouslyHeld: boolean,
): { triggered: boolean; held: boolean } {
  const pressed = Boolean(buttons?.[GAMEPAD_PROCEDURAL_ESCAPE_BUTTON]?.pressed);
  return gamepadMenuEdge(pressed, previouslyHeld);
}

/**
 * Pointer Lock is desktop-only in several touch browsers, notably iPhone Safari.
 * A missing method must be treated as a supported input mode difference rather
 * than an exception after the game menu has already been hidden.
 */
export function requestPointerLockIfSupported(target: PointerLockTarget): void {
  const request = target.requestPointerLock;
  if (typeof request !== 'function') return;
  try {
    const pending = request.call(target);
    if (pending && typeof pending.catch === 'function') {
      void pending.catch(() => undefined);
    }
  } catch {
    // Older implementations can throw synchronously. Keyboard, gamepad, and
    // touch controls remain usable without pointer lock.
  }
}

/**
 * Merges keyboard, pointer-lock mouse, gamepad, and dual touch sticks
 * into one InputFrame consumed by the player controller.
 */
export class InputManager {
  private keys = new Set<string>();
  private mouseDx = 0;
  private mouseDy = 0;
  private jumpBuffered = false;
  private pausePressed = false;
  private nextDreamPressed = false;
  private flashlightPressed = false;
  private proceduralEscapePressed = false;
  private touchSprint = false;
  private gamepadPauseHeld = false;
  private gamepadNextHeld = false;
  private gamepadFlashlightHeld = false;
  private gamepadProceduralHeld = false;
  private gamepadJumpHeld = false;
  private enabled = false;
  private stickCleanups: Array<() => void> = [];

  private moveStick: StickState = { x: 0, y: 0, active: false, pointerId: null };
  private lookStick: StickState = { x: 0, y: 0, active: false, pointerId: null };

  private readonly canvas: HTMLCanvasElement;
  private readonly touchRoot: HTMLElement;
  private readonly moveZone: HTMLElement;
  private readonly lookZone: HTMLElement;
  private readonly moveKnob: HTMLElement;
  private readonly lookKnob: HTMLElement;
  private readonly jumpButton: HTMLButtonElement;
  private readonly sprintButton: HTMLButtonElement;
  private readonly pauseButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly flashlightButton: HTMLButtonElement;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly onPauseRequested?: () => void,
  ) {
    this.canvas = canvas;
    this.touchRoot = el('touch-controls');
    this.moveZone = el('stick-move');
    this.lookZone = el('stick-look');
    this.moveKnob = this.moveZone.querySelector('.stick-knob') as HTMLElement;
    this.lookKnob = this.lookZone.querySelector('.stick-knob') as HTMLElement;
    this.jumpButton = el('touch-jump') as HTMLButtonElement;
    this.sprintButton = el('touch-sprint') as HTMLButtonElement;
    this.pauseButton = el('touch-pause') as HTMLButtonElement;
    this.nextButton = el('touch-next') as HTMLButtonElement;
    this.flashlightButton = el('touch-flashlight') as HTMLButtonElement;

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pointerup', this.onGlobalPointerUp);
    window.addEventListener('pointercancel', this.onGlobalPointerUp);

    this.jumpButton.addEventListener('pointerdown', this.onJumpDown);
    this.sprintButton.addEventListener('pointerdown', this.onSprintDown);
    this.sprintButton.addEventListener('pointerup', this.onSprintUp);
    this.sprintButton.addEventListener('pointercancel', this.onSprintUp);
    this.pauseButton.addEventListener('pointerdown', this.onPauseDown);
    this.nextButton.addEventListener('pointerdown', this.onNextDown);
    this.flashlightButton.addEventListener('pointerdown', this.onFlashlightDown);

    this.bindStick(this.moveZone, 'move');
    this.bindStick(this.lookZone, 'look');
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.keys.clear();
      this.mouseDx = 0;
      this.mouseDy = 0;
      this.jumpBuffered = false;
      this.pausePressed = false;
      this.nextDreamPressed = false;
      this.flashlightPressed = false;
      this.proceduralEscapePressed = false;
      this.touchSprint = false;
      this.gamepadPauseHeld = false;
      this.gamepadNextHeld = false;
      this.gamepadFlashlightHeld = false;
      this.gamepadProceduralHeld = false;
      this.sprintButton.classList.remove('is-active');
      this.resetStick('move');
      this.resetStick('look');
      if (document.pointerLockElement === this.canvas) {
        document.exitPointerLock();
      }
    }
    this.syncTouchVisibility();
  }

  /**
   * Edge-triggered Menu/Start press. Movement input is disabled while paused,
   * so this stays available and lets the same button resume.
   */
  pollGamepadMenu(): boolean {
    const pad = navigator.getGamepads?.()?.[0] ?? null;
    if (!pad) {
      this.gamepadPauseHeld = false;
      return false;
    }
    const menu = gamepadMenuEdge(Boolean(pad.buttons[9]?.pressed), this.gamepadPauseHeld);
    this.gamepadPauseHeld = menu.held;
    return menu.triggered;
  }

  /**
   * Edge-triggered left bumper. Movement input is disabled while paused, so
   * this stays available and can still choose the procedural room.
   */
  pollGamepadProceduralEscape(): boolean {
    const pad = navigator.getGamepads?.()?.[0] ?? null;
    if (!pad) {
      this.gamepadProceduralHeld = false;
      return false;
    }
    const escape = gamepadProceduralEscapePressed(pad.buttons, this.gamepadProceduralHeld);
    this.gamepadProceduralHeld = escape.held;
    return escape.triggered;
  }

  /** Remember a Menu/Start hold so the press that opened pause does not also close it. */
  captureGamepadMenuHold(): void {
    const pad = navigator.getGamepads?.()?.[0] ?? null;
    this.gamepadPauseHeld = Boolean(pad?.buttons[9]?.pressed);
    this.gamepadProceduralHeld = Boolean(
      pad?.buttons[GAMEPAD_PROCEDURAL_ESCAPE_BUTTON]?.pressed,
    );
  }

  requestPointerLock(): void {
    if (!this.enabled) return;
    const coarsePointer = window.matchMedia?.('(hover: none), (pointer: coarse)').matches;
    if (coarsePointer) return;
    if (document.pointerLockElement !== this.canvas) {
      requestPointerLockIfSupported(this.canvas);
    }
  }

  sample(dt: number): InputFrame {
    let moveX = 0;
    let moveZ = 0;
    let lookX = 0;
    let lookY = 0;
    let sprint = false;
    let jump = false;

    if (this.enabled) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ -= 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
      sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchSprint;

      moveX += this.moveStick.x;
      moveZ += -this.moveStick.y;

      lookX += this.mouseDx * PLAYER.lookSensitivity;
      lookY += this.mouseDy * PLAYER.lookSensitivity;
      this.mouseDx = 0;
      this.mouseDy = 0;

      lookX += this.lookStick.x * PLAYER.touchLookSensitivity * dt;
      lookY += this.lookStick.y * PLAYER.touchLookSensitivity * dt;

      const pad = navigator.getGamepads?.()[0];
      if (pad) {
        const lx = deadzone(pad.axes[0] ?? 0);
        const ly = deadzone(pad.axes[1] ?? 0);
        const rx = deadzone(pad.axes[2] ?? 0);
        const ry = deadzone(pad.axes[3] ?? 0);
        moveX += lx;
        moveZ += -ly;
        lookX += rx * PLAYER.gamepadLookSensitivity * dt;
        lookY += ry * PLAYER.gamepadLookSensitivity * dt;
        if (pad.buttons[0]?.pressed && !this.gamepadJumpHeld) jump = true;
        this.gamepadJumpHeld = Boolean(pad.buttons[0]?.pressed);
        if (pad.buttons[1]?.pressed) sprint = true;
        const gamepadPause = gamepadMenuEdge(
          Boolean(pad.buttons[9]?.pressed),
          this.gamepadPauseHeld,
        );
        if (gamepadPause.triggered) this.pausePressed = true;
        this.gamepadPauseHeld = gamepadPause.held;
        const gamepadNext = Boolean(pad.buttons[3]?.pressed);
        if (gamepadNext && !this.gamepadNextHeld) this.nextDreamPressed = true;
        this.gamepadNextHeld = gamepadNext;
        const gamepadFlashlight = Boolean(pad.buttons[2]?.pressed);
        if (gamepadFlashlight && !this.gamepadFlashlightHeld) this.flashlightPressed = true;
        this.gamepadFlashlightHeld = gamepadFlashlight;
        const gamepadProcedural = gamepadProceduralEscapePressed(
          pad.buttons,
          this.gamepadProceduralHeld,
        );
        if (gamepadProcedural.triggered) this.proceduralEscapePressed = true;
        this.gamepadProceduralHeld = gamepadProcedural.held;
      } else {
        this.gamepadPauseHeld = false;
        this.gamepadNextHeld = false;
        this.gamepadFlashlightHeld = false;
        this.gamepadProceduralHeld = false;
        this.gamepadJumpHeld = false;
      }

      if (this.jumpBuffered) {
        jump = true;
        this.jumpBuffered = false;
      }
    }

    const len = Math.hypot(moveX, moveZ);
    if (len > 1) {
      moveX /= len;
      moveZ /= len;
    }

    const pausePressed = this.pausePressed;
    this.pausePressed = false;
    const nextDreamPressed = this.nextDreamPressed;
    this.nextDreamPressed = false;
    const flashlightPressed = this.flashlightPressed;
    this.flashlightPressed = false;
    const proceduralEscapePressed = this.proceduralEscapePressed;
    this.proceduralEscapePressed = false;

    return {
      moveX,
      moveZ,
      lookX,
      lookY,
      sprint,
      jump,
      pausePressed,
      nextDreamPressed,
      flashlightPressed,
      proceduralEscapePressed,
    };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pointerup', this.onGlobalPointerUp);
    window.removeEventListener('pointercancel', this.onGlobalPointerUp);
    this.jumpButton.removeEventListener('pointerdown', this.onJumpDown);
    this.sprintButton.removeEventListener('pointerdown', this.onSprintDown);
    this.sprintButton.removeEventListener('pointerup', this.onSprintUp);
    this.sprintButton.removeEventListener('pointercancel', this.onSprintUp);
    this.pauseButton.removeEventListener('pointerdown', this.onPauseDown);
    this.nextButton.removeEventListener('pointerdown', this.onNextDown);
    this.flashlightButton.removeEventListener('pointerdown', this.onFlashlightDown);
    for (const cleanup of this.stickCleanups) cleanup();
    this.stickCleanups = [];
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.enabled) return;
    if (e.code === 'Escape') {
      this.pausePressed = true;
      return;
    }
    if (isNextDreamKey(e)) {
      e.preventDefault();
      this.nextDreamPressed = true;
      return;
    }
    if (isFlashlightKey(e)) {
      e.preventDefault();
      this.flashlightPressed = true;
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      this.jumpBuffered = true;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.enabled || document.pointerLockElement !== this.canvas) return;
    this.mouseDx += e.movementX;
    this.mouseDy += e.movementY;
  };

  private onPointerLockChange = (): void => {
    // Pause is handled by game when lock is lost while playing.
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.mouseDx = 0;
    this.mouseDy = 0;
    this.jumpBuffered = false;
    this.pausePressed = false;
    this.nextDreamPressed = false;
    this.flashlightPressed = false;
    this.proceduralEscapePressed = false;
    this.touchSprint = false;
    this.gamepadPauseHeld = false;
    this.gamepadNextHeld = false;
    this.gamepadFlashlightHeld = false;
    this.gamepadProceduralHeld = false;
    this.gamepadJumpHeld = false;
    this.sprintButton.classList.remove('is-active');
    this.resetStick('move');
    this.resetStick('look');
  };

  private onJumpDown = (event: PointerEvent): void => {
    if (!this.enabled) return;
    event.preventDefault();
    this.jumpBuffered = true;
  };

  private onGlobalPointerUp = (event: PointerEvent): void => {
    if (this.touchSprint) {
      this.touchSprint = false;
      this.sprintButton.classList.remove('is-active');
    }
    if (this.moveStick.pointerId === event.pointerId) this.resetStick('move');
    if (this.lookStick.pointerId === event.pointerId) this.resetStick('look');
  };

  private onSprintDown = (event: PointerEvent): void => {
    if (!this.enabled) return;
    event.preventDefault();
    this.touchSprint = true;
    this.sprintButton.classList.add('is-active');
    try {
      this.sprintButton.setPointerCapture(event.pointerId);
    } catch {
      // Some embedded browsers do not expose pointer capture; the global
      // pointer-up/cancel path still clears sprint.
    }
  };

  private onSprintUp = (event: PointerEvent): void => {
    event.preventDefault();
    this.touchSprint = false;
    this.sprintButton.classList.remove('is-active');
  };

  private onPauseDown = (event: PointerEvent): void => {
    if (!this.enabled) return;
    event.preventDefault();
    if (this.onPauseRequested) {
      this.onPauseRequested();
      return;
    }
    this.pausePressed = true;
  };

  private onNextDown = (event: PointerEvent): void => {
    if (!this.enabled) return;
    event.preventDefault();
    this.nextDreamPressed = true;
  };

  private onFlashlightDown = (event: PointerEvent): void => {
    if (!this.enabled) return;
    event.preventDefault();
    this.flashlightPressed = true;
  };

  private bindStick(zone: HTMLElement, which: 'move' | 'look'): void {
    const maxRadius = 40;

    const onDown = (e: PointerEvent): void => {
      if (!this.enabled) return;
      e.preventDefault();
      const stick = which === 'move' ? this.moveStick : this.lookStick;
      stick.active = true;
      stick.pointerId = e.pointerId;
      try {
        zone.setPointerCapture(e.pointerId);
      } catch {
        // The window-level pointer-up/cancel path still releases the stick.
      }
      this.updateStick(zone, which, e, maxRadius);
    };

    const onMove = (e: PointerEvent): void => {
      const stick = which === 'move' ? this.moveStick : this.lookStick;
      if (!stick.active || stick.pointerId !== e.pointerId) return;
      e.preventDefault();
      this.updateStick(zone, which, e, maxRadius);
    };

    const onUp = (e: PointerEvent): void => {
      const stick = which === 'move' ? this.moveStick : this.lookStick;
      if (stick.pointerId !== e.pointerId) return;
      this.resetStick(which);
    };

    zone.addEventListener('pointerdown', onDown);
    zone.addEventListener('pointermove', onMove);
    zone.addEventListener('pointerup', onUp);
    zone.addEventListener('pointercancel', onUp);
    this.stickCleanups.push(() => {
      zone.removeEventListener('pointerdown', onDown);
      zone.removeEventListener('pointermove', onMove);
      zone.removeEventListener('pointerup', onUp);
      zone.removeEventListener('pointercancel', onUp);
    });
  }

  private updateStick(
    zone: HTMLElement,
    which: 'move' | 'look',
    e: PointerEvent,
    maxRadius: number,
  ): void {
    const rect = zone.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const mag = Math.hypot(dx, dy);
    if (mag > maxRadius) {
      dx = (dx / mag) * maxRadius;
      dy = (dy / mag) * maxRadius;
    }
    const stick = which === 'move' ? this.moveStick : this.lookStick;
    stick.x = dx / maxRadius;
    stick.y = dy / maxRadius;
    const knob = which === 'move' ? this.moveKnob : this.lookKnob;
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  private resetStick(which: 'move' | 'look'): void {
    const stick = which === 'move' ? this.moveStick : this.lookStick;
    stick.x = 0;
    stick.y = 0;
    stick.active = false;
    stick.pointerId = null;
    const knob = which === 'move' ? this.moveKnob : this.lookKnob;
    knob.style.transform = 'translate(0px, 0px)';
  }

  private syncTouchVisibility(): void {
    const coarse = window.matchMedia('(hover: none), (pointer: coarse)').matches;
    if (this.enabled && coarse) {
      this.touchRoot.classList.remove('hidden');
      this.touchRoot.setAttribute('aria-hidden', 'false');
    } else {
      this.touchRoot.classList.add('hidden');
      this.touchRoot.setAttribute('aria-hidden', 'true');
    }
  }
}

function deadzone(v: number, z = 0.18): number {
  if (Math.abs(v) < z) return 0;
  const sign = Math.sign(v);
  return sign * ((Math.abs(v) - z) / (1 - z));
}

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node;
}
