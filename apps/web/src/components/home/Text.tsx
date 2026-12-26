import { Fragment } from 'react';
import { Unbroken } from '../ui';

/** Unbroken, and ML-KEM-768 stays on one line as well. */
export const Text = ({ children }: { children: string }) =>
  children.split('ML-KEM-768').map((part, i) => <Fragment key={i}>{i > 0 && <span style={{ whiteSpace: 'nowrap' }}>ML-KEM-768</span>}<Unbroken>{part}</Unbroken></Fragment>);
