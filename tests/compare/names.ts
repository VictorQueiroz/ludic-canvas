export const scenes = ['idle', 'update', 'scroll', 'resize', 'mount'] as const;
export type Scene = (typeof scenes)[number];
