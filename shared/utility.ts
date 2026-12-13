import lodash from 'lodash';
import type { DataObject, PageData } from 'mobx-restful';

const { isString } = lodash;

export type Page<D extends DataObject> = Required<PageData<D>>;

export const isNonEmptyString = (value: unknown): value is string =>
  isString(value) && !!value.trim();

export const logFailure = (message: string, error: unknown) =>
  console.error(message, error instanceof Error ? error.name : typeof error);
