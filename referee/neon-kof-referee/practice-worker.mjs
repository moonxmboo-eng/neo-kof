import {parentPort,workerData} from 'node:worker_threads';
import {runPractice} from './matches.mjs';

parentPort.on('message', ({id,request}) => {
  try {
    // The previous worker received a fresh clone for each benchmark.
    const report = runPractice(request,structuredClone(workerData.programs));
    parentPort.postMessage({id,report});
  } catch (error) {
    parentPort.postMessage({id,error:typeof error?.message === 'string' ? error.message : '练习进程未完成'});
  }
});
