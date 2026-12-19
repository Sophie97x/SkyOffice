// ts-node-dev only calls rimraf.sync on its compiled cache directory.
const { rmSync } = require('node:fs')

exports.sync = (directory) => rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
