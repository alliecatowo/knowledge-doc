export function Diff({ patch }: { patch: string }) {
  return (
    <pre className="diff" tabIndex={0} aria-label="Proposed patch">
      {patch
        .trimEnd()
        .split('\n')
        .map((line, i) => (
          <span
            key={i}
            className={
              line.startsWith('@@')
                ? 'context'
                : line.startsWith('+++') || line.startsWith('---')
                  ? 'fileline'
                  : line.startsWith('+')
                    ? 'added'
                    : line.startsWith('-')
                      ? 'removed'
                      : ''
            }
          >
            {line || ' '}
          </span>
        ))}
    </pre>
  )
}
