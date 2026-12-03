/**
 * The train marker (DESIGN.md §7): a notched arrow pointing north, centered on the train, as SVG
 * path data in CSS px. Rotate it by the train's bearing. The notch keeps it from reading as the
 * ▲ attention signal.
 */
export const TRAIN_ARROW_PATH = "M0 -8L6.5 7L0 3.5L-6.5 7Z";

/** Width of the ring around the arrow that separates it from the route stroke beneath. */
export const TRAIN_ARROW_RING = 1.6;
