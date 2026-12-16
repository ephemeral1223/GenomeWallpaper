// Per task-00 §11, build commands not yet implemented must print NOT_IMPLEMENTED and exit non-zero.
const name = process.argv[2] || 'unknown';
console.error('[NOT_IMPLEMENTED] ' + name + ': not implemented in task-00 revision round. See docs/tasks/00-capability-probe.md.');
process.exit(1);
