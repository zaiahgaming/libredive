import { useEffect, useRef } from 'react';
import { targetRegistry } from './targetRegistry.js';

export function useTargetRef<T extends HTMLElement = HTMLElement>(
  key: string,
  meta: {
    role: string;
    name: string;
    appName: string;
    isSensitive?: boolean;
    getValue?: () => string | undefined;
  },
) {
  const ref = useRef<T | null>(null);
  const metaRef = useRef(meta);
  metaRef.current = meta;

  useEffect(() => {
    return targetRegistry.register({
      key,
      role: metaRef.current.role,
      name: metaRef.current.name,
      appName: metaRef.current.appName,
      isSensitive: metaRef.current.isSensitive,
      getElement: () => ref.current,
      getValue: () => metaRef.current.getValue?.(),
    });
  }, [key]);

  return ref;
}
