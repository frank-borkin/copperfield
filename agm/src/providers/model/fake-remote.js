import { registerProvider } from '../registry.js'
import { createFakeModel } from './fake.js'

// Same behaviour as the fake model but flagged remote, for testing that
// Local_Mode refuses remote providers.
registerProvider('model', 'fake-remote', {
    locality: 'remote',
    create: (options) => createFakeModel(options),
})
