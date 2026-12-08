/**
 * Produces the mock reply for a message sent by the code under test.
 */
export type RuntimeMessageResponder = (
  message: Record<string, unknown>,
) => unknown

/**
 * Records each browser runtime message before delivering its configured reply.
 */
export function createRuntimeMessaging(respond: RuntimeMessageResponder) {
  const calls: Record<string, unknown>[] = []
  const browser = {
    runtime: {
      sendMessage(message: Record<string, unknown>) {
        calls.push(structuredClone(message))

        return respond(message)
      },
    },
  }

  return {
    browser,
    calls,
  }
}
