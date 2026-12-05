export type VisualRole = 'sky' | 'cloud' | 'fog' | 'light-shaft' | 'post' | 'overlay' | 'graphic';
export declare const VISUAL_ROLES: readonly VisualRole[];
export declare function setVisualMesh(mesh: object, owner: string, role: VisualRole): void;
export declare function clearVisualMesh(mesh: object): void;
export declare function visualMesh(mesh: object | undefined): { readonly owner: string; readonly role: VisualRole } | undefined;
