// @ts-ignore - tsdown requires .ts extension for config imports
import base from '../../tsdown.base.ts';

export default {
	...base,
	entry: ['src/index.ts', 'src/s3.ts', 'src/r2.ts', 'src/azure.ts', 'src/gcs.ts'],
	external: [/^@aws-sdk\//, /^@azure\//, /^@google-cloud\//, 'keyv', 'hookified'],
};
