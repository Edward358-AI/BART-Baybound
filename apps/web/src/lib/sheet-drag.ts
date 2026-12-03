export type ModalSheetSnap = "default" | "full";
export type MapSheetSnap = "peek" | "half" | "full";

const FLICK_VELOCITY_PX_PER_MS = 0.45;

/**
 * Resolves the resting state of a modal bottom sheet after a drag or flick release.
 * `deltaY` is `endY - startY` (positive downward), and `velocityY` is px/ms.
 */
export function resolveModalSheetSnap({
  startSnap,
  startHeight,
  naturalHeight,
  fullHeight,
  deltaY,
  velocityY,
}: {
  startSnap: ModalSheetSnap;
  startHeight: number;
  naturalHeight: number;
  fullHeight: number;
  deltaY: number;
  velocityY: number;
}): ModalSheetSnap | "closed" {
  const canExpand = fullHeight - naturalHeight > 48;
  const effectiveHeight = startHeight - deltaY;

  if (velocityY > FLICK_VELOCITY_PX_PER_MS && deltaY > 24) {
    if (startSnap === "full" && effectiveHeight > naturalHeight * 0.7) {
      return "default";
    }
    return "closed";
  }

  if (velocityY < -FLICK_VELOCITY_PX_PER_MS && deltaY < -24) {
    return canExpand ? "full" : "default";
  }

  const dismissThreshold = naturalHeight - Math.min(110, naturalHeight * 0.3);
  if (effectiveHeight < dismissThreshold) {
    return "closed";
  }

  if (canExpand && effectiveHeight > (naturalHeight + fullHeight) / 2) {
    return "full";
  }

  return "default";
}

/**
 * Resolves the resting detent of the 3-stop map sheet (`peek`, `half`, `full`)
 * after a drag or flick release.
 */
export function resolveMapSheetSnap({
  startSnap,
  height,
  peekHeight,
  halfHeight,
  fullHeight,
  deltaY,
  velocityY,
}: {
  startSnap: MapSheetSnap;
  height: number;
  peekHeight: number;
  halfHeight: number;
  fullHeight: number;
  deltaY: number;
  velocityY: number;
}): MapSheetSnap {
  if (velocityY < -FLICK_VELOCITY_PX_PER_MS && deltaY < -20) {
    return startSnap === "peek" ? "half" : "full";
  }

  if (velocityY > FLICK_VELOCITY_PX_PER_MS && deltaY > 20) {
    return startSnap === "full" ? "half" : "peek";
  }

  const snaps: [MapSheetSnap, number][] = [
    ["peek", peekHeight],
    ["half", halfHeight],
    ["full", fullHeight],
  ];
  const [nearest] = snaps.reduce((a, b) =>
    Math.abs(b[1] - height) < Math.abs(a[1] - height) ? b : a,
  );
  return nearest;
}
