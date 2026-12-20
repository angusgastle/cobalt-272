import { Euler, Matrix4, type PerspectiveCamera, Quaternion, Vector3 } from "three/webgpu";

const DEG = Math.PI / 180;

/** Something for the camera to follow from behind. */
export interface ChaseTarget {
	position: Vector3;
	readonly heading: number;
	readonly speed: number;
}

/** Chase drag pitch (radians) at which the camera is fully dived. */
const DIVE_PITCH = 46 * DEG;

/** Scroll zoom limits, in doublings of the chase distance. */
const ZOOM_IN = 1;
const ZOOM_OUT = 0.8;
/** Metres the bank camera moves per unit of zoom, in and out. */
const BANK_DOLLY_IN = 6;
const BANK_DOLLY_OUT = 3;

/**
 * On a portrait screen the view is too narrow to reach the moored boat, off
 * to the left: turn this far toward it (in full at phone proportions), so
 * the boat comes into the frame's edge without the whole model on show.
 */
const PORTRAIT_YAW = 10 * DEG;
/** After the wheel brings the zoom back to rest, it holds there this long (ms). */
const ZOOM_DETENT = 240;

/** Seconds for the camera to crane between the bank and the boat. */
const HANDOVER = 2.2;

/** How far the showcase camera sits from the boat, in metres. */
export const SHOWCASE_DISTANCE = 12.5;

export interface CameraRig {
	/** Follow `target` from behind, or go back to the bank with null. */
	setChase: (target: ChaseTarget | null) => void;
	/**
	 * While chasing: leave the stern for a low, near-still view of the boat
	 * from `azimuth` (radians round the boat; 0 is south of it), aimed above
	 * the boat so a screen standing beyond it fills the upper frame. Off
	 * returns to the chase.
	 */
	setShowcase: (on: boolean, azimuth?: number) => void;
	update: (dt: number, time: number) => void;
	dispose: () => void;
}

/**
 * A gentle hero camera: it drifts on its own, leans with the pointer,
 * and can be dragged (or steered with the arrow keys) within limits so
 * the view never leaves the composed part of the scene.
 */
export const createCameraRig = (
	camera: PerspectiveCamera,
	element: HTMLElement,
	reducedMotion: boolean
): CameraRig => {
	// Positioned slightly closer and higher overlooking the mossy bay shallows
	// with a wider lens (~58° FOV) to match the dramatic foreground depth of the reference target.
	const base = new Vector3(0.45, 3.15, 11.8);
	const baseYaw = -3 * DEG;
	const basePitch = -11.5 * DEG;
	const yawLimit = 44 * DEG;
	const pitchMin = -25 * DEG;
	const pitchMax = 6 * DEG;

	let dragYaw = 0;
	let dragPitch = 0;
	let yaw = 0;
	let pitch = 0;
	let pointerX = 0;
	let pointerY = 0;
	let leanX = 0;
	let leanY = 0;
	let dragging = false;
	let lastX = 0;
	let lastY = 0;
	/** Scroll zoom: positive is in, negative out. Smoothed into `zoom`. */
	let zoomTarget = 0;
	let zoom = 0;
	/** Until when the zoom holds at rest (see ZOOM_DETENT). */
	let detentUntil = 0;

	const clampLook = () => {
		dragYaw = Math.min(yawLimit, Math.max(-yawLimit, dragYaw));
		// Behind the boat, dragging further down takes the camera under the
		// surface, about two metres down, looking up at the hull.
		const top = chase ? DIVE_PITCH : pitchMax - basePitch;
		dragPitch = Math.min(top, Math.max(pitchMin - basePitch, dragPitch));
	};

	const onPointerDown = (e: PointerEvent) => {
		if (e.button !== 0) return;
		dragging = true;
		lastX = e.clientX;
		lastY = e.clientY;
		element.setPointerCapture(e.pointerId);
	};
	const onPointerMove = (e: PointerEvent) => {
		const rect = element.getBoundingClientRect();
		pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
		pointerY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
		if (!dragging) return;
		const perPixel = (camera.fov * DEG) / rect.height;
		dragYaw += (e.clientX - lastX) * perPixel;
		dragPitch += (e.clientY - lastY) * perPixel;
		lastX = e.clientX;
		lastY = e.clientY;
		clampLook();
	};
	const onPointerUp = (e: PointerEvent) => {
		dragging = false;
		if (element.hasPointerCapture(e.pointerId)) element.releasePointerCapture(e.pointerId);
	};
	// The wheel (and a trackpad pinch, which arrives as a wheel event with
	// ctrlKey) zooms the view instead of scrolling the page.
	// Passing back through the composed view, the zoom stops there and holds
	// while that wheel gesture lasts, so scrolling back the way you came lands
	// on the view you started from instead of overshooting it. (The limits
	// differ each way, so without this a long scroll out and back again
	// ended zoomed right in.)
	const onWheel = (e: WheelEvent) => {
		e.preventDefault();
		const now = performance.now();
		if (now < detentUntil) {
			detentUntil = now + ZOOM_DETENT;
			return;
		}
		const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
		const rate = e.ctrlKey ? 0.01 : 0.0016;
		const next = Math.min(ZOOM_IN, Math.max(-ZOOM_OUT, zoomTarget - e.deltaY * lines * rate));
		if (zoomTarget !== 0 && Math.sign(next) !== Math.sign(zoomTarget)) {
			zoomTarget = 0;
			detentUntil = now + ZOOM_DETENT;
			return;
		}
		zoomTarget = next;
	};
	let chase: ChaseTarget | null = null;
	/** The last boat followed: still framed while the camera cranes back to the bank. */
	let follow: ChaseTarget | null = null;
	/** 0 on the bank, 1 behind the boat; eased between them. */
	let handover = 0;
	/** Where the chase camera has got to, smoothed on its own. */
	const chaseAt = new Vector3();
	let chaseFresh = true;
	const chaseQuat = new Quaternion();
	const bankAt = new Vector3();
	const bankQuat = new Quaternion();
	const aim = new Matrix4();
	const worldUp = new Vector3(0, 1, 0);
	const chaseFrom = new Vector3();
	const chaseLook = new Vector3();
	const showFrom = new Vector3();
	const showLook = new Vector3();
	const look = new Vector3();
	const forward = new Vector3();
	const bankEuler = new Euler();
	let showcase = false;
	let showAmount = 0;
	let showAngle = 0;
	const onKeyDown = (e: KeyboardEvent) => {
		// While driving, the arrow keys belong to the boat.
		if (chase) return;
		const step = 4 * DEG;
		if (e.key === "ArrowLeft") dragYaw += step;
		else if (e.key === "ArrowRight") dragYaw -= step;
		else if (e.key === "ArrowUp") dragPitch += step * 0.6;
		else if (e.key === "ArrowDown") dragPitch -= step * 0.6;
		else return;
		e.preventDefault();
		clampLook();
	};

	element.addEventListener("pointerdown", onPointerDown);
	element.addEventListener("pointermove", onPointerMove);
	element.addEventListener("pointerup", onPointerUp);
	element.addEventListener("pointercancel", onPointerUp);
	element.addEventListener("keydown", onKeyDown);
	element.addEventListener("wheel", onWheel, { passive: false });

	const update = (dt: number, time: number) => {
		const ease = 1 - Math.exp(-dt * 5);
		const slow = 1 - Math.exp(-dt * 2);
		yaw += (dragYaw - yaw) * ease;
		pitch += (dragPitch - pitch) * ease;
		zoom += (zoomTarget - zoom) * (1 - Math.exp(-dt * 6));
		leanX += (pointerX - leanX) * slow;
		leanY += (pointerY - leanY) * slow;

		// The chase view: computed whenever there is a boat to frame, so the
		// camera can crane between it and the bank.
		const target = chase ?? follow;
		if (target) chasePose(dt, time, target);
		bankPose(time);
		handover = Math.min(1, Math.max(0, handover + (chase ? dt : -dt) / HANDOVER));
		const k = handover * handover * (3 - 2 * handover);
		if (!target || k === 0) {
			camera.position.copy(bankAt);
			camera.quaternion.copy(bankQuat);
		} else if (k === 1) {
			camera.position.copy(chaseAt);
			camera.quaternion.copy(chaseQuat);
		} else {
			camera.position.lerpVectors(bankAt, chaseAt, k);
			// Rise through the middle of the move, like a crane, so the
			// camera clears the trees and the bank on its way: higher the
			// further it has to travel.
			const reach = bankAt.distanceTo(chaseAt);
			camera.position.y += Math.sin(Math.PI * k) * Math.min(22, 3 + reach * 0.3);
			camera.quaternion.slerpQuaternions(bankQuat, chaseQuat, k);
		}
		camera.updateMatrixWorld();
	};

	const lookFrom = (out: Quaternion, eye: Vector3, at: Vector3) => {
		aim.lookAt(eye, at, worldUp);
		out.setFromRotationMatrix(aim);
	};

	const chasePose = (dt: number, time: number, target: ChaseTarget) => {
		// Wide cinematic chase view behind and slightly above the boat.
		const around = target.heading + yaw * 2.4;
		// How far into a dive the camera is: 0 above the water, 1 at depth.
		// Zooming in brings the camera closer and lower, out further and higher.
		const reach = 2 ** -zoom;
		const height = 3.45 * reach - pitch * 7 - leanY * 0.2;
		const dive = Math.min(1, Math.max(0, (0.6 - height) / 2.6));
		// Under water the visibility is short: come in closer.
		const back = (9.2 * reach + Math.abs(target.speed) * 0.24) * (1 - dive * 0.3);
		chaseFrom.set(
			target.position.x + Math.sin(around) * back,
			height,
			target.position.z + Math.cos(around) * back
		);
		chaseLook.set(
			target.position.x - Math.sin(target.heading) * 3.2 * (1 - dive),
			1.15 - dive * 1.55,
			target.position.z - Math.cos(target.heading) * 3.2 * (1 - dive)
		);
		if (chaseFresh) {
			chaseAt.copy(chaseFrom);
			chaseFresh = false;
		}

		showAmount += ((showcase ? 1 : 0) - showAmount) * (1 - Math.exp(-dt * 1.6));
		if (showAmount < 0.002 && !showcase) showAmount = 0;
		if (showAmount === 0) {
			chaseAt.lerp(chaseFrom, 1 - Math.exp(-dt * 3.5));
			lookFrom(chaseQuat, chaseAt, chaseLook);
			return;
		}

		// Showcase: low on the water, swaying a few degrees either side of
		// one bearing, so the screen beyond the boat shifts behind it the
		// way a distant thing does when you move your head.
		const sway = reducedMotion ? 0 : Math.sin(time * 0.17) * 0.11;
		const sx = Math.sin(showAngle + sway);
		const sz = Math.cos(showAngle + sway);
		showFrom.set(
			target.position.x + sx * SHOWCASE_DISTANCE * reach,
			1.55 + Math.sin(time * 0.31) * 0.12,
			target.position.z + sz * SHOWCASE_DISTANCE * reach
		);
		showLook.set(target.position.x, camera.aspect > 1.15 ? 2.75 : 3.6, target.position.z);
		const blend = showAmount * showAmount * (3 - 2 * showAmount);
		chaseAt.lerp(
			look.copy(chaseFrom).lerp(showFrom, blend),
			1 - Math.exp(-dt * (showcase ? 2.2 : 3.5))
		);
		look.copy(chaseLook).lerp(showLook, blend);
		lookFrom(chaseQuat, chaseAt, look);
	};

	const bankPose = (time: number) => {
		const drift = reducedMotion ? 0 : 1;
		// Leaning and dragging belong to whichever view has the controls.
		const own = chase ? 0 : 1;
		bankAt.set(
			base.x + leanX * 0.45 * own + Math.sin(time * 0.11) * 0.4 * drift,
			base.y - leanY * 0.12 * own + Math.sin(time * 0.17) * 0.07 * drift,
			base.z + Math.cos(time * 0.09) * 0.35 * drift
		);
		const portrait = Math.min(1, Math.max(0, (1 - camera.aspect) / 0.5));
		const finalYaw =
			baseYaw +
			portrait * PORTRAIT_YAW +
			(yaw - leanX * 2.2 * DEG) * own +
			Math.sin(time * 0.07) * 1.2 * DEG * drift;
		const finalPitch = basePitch + (pitch - leanY * 1.1 * DEG) * own;
		bankEuler.set(finalPitch, finalYaw, 0, "YXZ");
		bankQuat.setFromEuler(bankEuler);
		// Zoom on the bank dollies along the view: out to the edge of the
		// trees behind, in over the shallows, never below head height.
		const zoomed = chase ? 0 : zoom;
		const dolly = zoomed * (zoomed > 0 ? BANK_DOLLY_IN : BANK_DOLLY_OUT);
		if (dolly !== 0) {
			bankAt.addScaledVector(forward.set(0, 0, -1).applyQuaternion(bankQuat), dolly);
			bankAt.y = Math.max(bankAt.y, 1.4);
		}
	};

	return {
		setChase: (target) => {
			if (target && !chase) chaseFresh = handover === 0;
			chase = target;
			if (target) follow = target;
			dragYaw = 0;
			dragPitch = 0;
			showcase = false;
			showAmount = 0;
			zoomTarget = 0;
		},
		setShowcase: (on, azimuth) => {
			if (on && azimuth !== undefined) showAngle = azimuth;
			showcase = on;
		},
		update,
		dispose: () => {
			element.removeEventListener("pointerdown", onPointerDown);
			element.removeEventListener("pointermove", onPointerMove);
			element.removeEventListener("pointerup", onPointerUp);
			element.removeEventListener("pointercancel", onPointerUp);
			element.removeEventListener("keydown", onKeyDown);
			element.removeEventListener("wheel", onWheel);
		},
	};
};
