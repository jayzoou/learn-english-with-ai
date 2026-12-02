import { useCallback, useEffect, useRef, useState } from 'react'

/** Serializes writes, retains edits after failures, and flushes before AI actions. */
export function useAutosave<T>(
  initial: T,
  read: (doc: T) => string,
  save: (doc: T, text: string) => Promise<T>,
  storageKey: string,
  enabled = true,
) {
  const [doc, setDoc] = useState(initial)
  const [text, setTextState] = useState(() => localStorage.getItem(storageKey) ?? read(initial))
  const [status, setStatus] = useState<'saved' | 'saving' | 'error'>('saved')
  const [error, setError] = useState('')
  const docRef = useRef(initial),
    textRef = useRef(text),
    chain = useRef<Promise<T>>(Promise.resolve(initial))
  const readRef = useRef(read),
    saveRef = useRef(save),
    enabledRef = useRef(enabled),
    mounted = useRef(true)
  readRef.current = read
  saveRef.current = save
  enabledRef.current = enabled
  const setText = useCallback(
    (value: string) => {
      textRef.current = value
      setTextState(value)
      localStorage.setItem(storageKey, value)
    },
    [storageKey],
  )
  const flush = useCallback(() => {
    const promise = chain.current
      .catch(() => docRef.current)
      .then(async () => {
        const snapshot = textRef.current
        if (!enabledRef.current || snapshot === readRef.current(docRef.current))
          return docRef.current
        if (mounted.current) {
          setStatus('saving')
          setError('')
        }
        try {
          const saved = await saveRef.current(docRef.current, snapshot)
          docRef.current = saved
          if (mounted.current) {
            setDoc(saved)
            setStatus('saved')
          }
          if (textRef.current === snapshot) localStorage.removeItem(storageKey)
          return saved
        } catch (cause) {
          if (mounted.current) {
            setStatus('error')
            setError(cause instanceof Error ? cause.message : '自动保存失败，本地草稿已保留。')
          }
          throw cause
        }
      })
    chain.current = promise
    return promise
  }, [storageKey])
  const replace = useCallback(
    (next: T) => {
      docRef.current = next
      textRef.current = readRef.current(next)
      setDoc(next)
      setTextState(textRef.current)
      setStatus('saved')
      setError('')
      localStorage.removeItem(storageKey)
    },
    [storageKey],
  )
  useEffect(() => {
    if (!enabled || text === readRef.current(docRef.current)) return
    const timeout = setTimeout(() => {
      void flush().catch(() => {})
    }, 800)
    return () => clearTimeout(timeout)
  }, [text, enabled, flush])
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (enabledRef.current && textRef.current !== readRef.current(docRef.current)) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => {
      mounted.current = false
      window.removeEventListener('beforeunload', beforeUnload)
      void flush().catch(() => {})
    }
  }, [flush])
  return { doc, text, setText, flush, replace, status, error }
}
