import { beforeEach, describe, expect, it, vi } from "vitest"
import { EventEmitter } from "events"

// The web app's realtime connection (apps/web/src/lib/socket.ts) after a password change: the server closes
// this tab's socket (it carried the old session) and the response sets the new cookie. reconnectSocket()
// must end in one attempt made after that, even when an attempt with the old cookie was still in flight
// and is refused only later. socket.io-client is faked: `active` = an attempt in flight or the client
// reconnecting by itself; a refusal by the server's handshake ends with active false.

class FakeSocket extends EventEmitter {
  connected = false
  active = false
  io = new EventEmitter()
  connect = vi.fn(() => { this.active = true; return this })
  disconnect = vi.fn(() => { this.active = false; this.connected = false; return this })
  /** The attempt in flight was refused by the handshake. */
  refuse(message: string) { this.active = false; this.emit("connect_error", new Error(message)) }
  /** The attempt in flight connected. */
  accept() { this.active = false; this.connected = true; this.emit("connect") }
}

const fake = vi.hoisted(() => ({ socket: null as unknown }))

function fakeClient() {
  return {
    io: () => {
      const s = new FakeSocket()
      s.active = true // io() starts connecting at once
      fake.socket = s
      return s
    },
  }
}
// The web app resolves its own copy when apps/web has its node_modules installed, the root's otherwise.
vi.mock("socket.io-client", () => fakeClient())
vi.mock("../../apps/web/node_modules/socket.io-client/build/esm-debug/index.js", () => fakeClient())

async function load() {
  vi.resetModules()
  const mod = await import("../../apps/web/src/lib/socket")
  await mod.getSocket()
  return { mod, s: fake.socket as FakeSocket }
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })))
})

describe("web realtime reconnect after a password change", () => {
  it("an attempt in flight (old cookie) refused after the response: one more attempt follows", async () => {
    const { mod, s } = await load()
    mod.reconnectSocket() // response arrived while the old attempt is still in flight
    expect(s.connect).not.toHaveBeenCalled()
    s.refuse("Invalid session")
    expect(s.connect).toHaveBeenCalledTimes(1)
    // That attempt (new cookie) connects; a later refusal is not retried for this reason again.
    s.accept()
    s.connected = false
    s.refuse("Invalid session")
    expect(s.connect).toHaveBeenCalledTimes(1)
  })

  it("an attempt in flight that connects needs nothing more", async () => {
    const { mod, s } = await load()
    mod.reconnectSocket()
    s.accept()
    expect(s.connect).not.toHaveBeenCalled()
  })

  it("a socket already refused (idle) reconnects at once; a connected one is left alone", async () => {
    const { mod, s } = await load()
    s.refuse("Invalid session") // the old-cookie reconnect was refused before the response
    expect(s.connect).not.toHaveBeenCalled() // a session refusal is final on its own
    mod.reconnectSocket()
    expect(s.connect).toHaveBeenCalledTimes(1)
    s.accept()
    mod.reconnectSocket()
    expect(s.connect).toHaveBeenCalledTimes(1)
  })

  it("signing out drops a pending reconnect", async () => {
    const { mod, s } = await load()
    mod.reconnectSocket()
    mod.disconnectSocket()
    s.refuse("Invalid session")
    expect(s.connect).not.toHaveBeenCalled()
  })
})
