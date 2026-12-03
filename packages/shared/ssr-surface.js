// SSR stores the world normal in RGB10 and its surface class in the two-bit alpha of the same target.
// Zero is a missing normal and 1 is an ordinary surface. The unbounded water sheet uses code 2 of 3.
export const ssrOpenWater = '2.0/3.0';
