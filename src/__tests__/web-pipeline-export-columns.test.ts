import { describe, expect, it } from 'vitest'

/**
 * The web Pipeline's Download Excel waits for the app config (Argus on dev f29ec4ff): a click while the config is
 * still loading must not ask for the legacy columns. PipelineView disables the button while this answers null and
 * sends `columns=legacy` (pipelineApi.exportXlsx's legacyColumns) only for "legacy".
 */

import { pipelineExportColumns } from '../../apps/web/src/lib/web-launch'

describe('pipelineExportColumns (the board Excel export)', () => {
  it('has no answer while the config is loading, so the export waits', () => {
    expect(pipelineExportColumns(undefined, true)).toBeNull()
    expect(pipelineExportColumns(null, true)).toBeNull()
    // Loading wins over anything already in hand.
    expect(pipelineExportColumns({ flags: { webPipelineV8: true } }, true)).toBeNull()
    expect(pipelineExportColumns({ flags: { webPipelineV8: false } }, true)).toBeNull()
  })
  it('asks for the v8 columns once the config says Pipeline v8 is on (its own flag or the launch switch)', () => {
    expect(pipelineExportColumns({ flags: { webPipelineV8: true } }, false)).toBe('v8')
    expect(pipelineExportColumns({ flags: { web017Launch: true } }, false)).toBe('v8')
    expect(pipelineExportColumns({ flags: { webPipelineV8: true, web017Launch: false } }, false)).toBe('v8')
  })
  it('asks for the legacy columns once the config says v8 is off', () => {
    expect(pipelineExportColumns({ flags: { webPipelineV8: false } }, false)).toBe('legacy')
    expect(pipelineExportColumns({ flags: {} }, false)).toBe('legacy')
    expect(pipelineExportColumns({ flags: null }, false)).toBe('legacy')
  })
  it('treats a config that failed to load as off, like the rest of the fail-closed screen', () => {
    expect(pipelineExportColumns(undefined, false)).toBe('legacy')
  })
})
