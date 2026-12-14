import 'lodash';

declare module 'lodash' {
  interface LoDashStatic {
    // Lodash's types currently declare this as boolean rather than a guard.
    isPlainObject(value: unknown): value is Record<string, unknown>;
  }
}
