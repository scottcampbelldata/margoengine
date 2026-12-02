// The Node globals the production tools use, for the undeclared-name check (tests/film-undeclared-names.test.js), which
// runs TypeScript with imports not followed, so @types/node's references are not read.
declare const process: any;
declare const Buffer: any;
declare const global: any;
