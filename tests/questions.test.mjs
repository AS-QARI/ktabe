import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.BroadcastChannel = undefined;
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null }, configurable: true });
const {
  createQuestion, updateQuestion, listQuestions, deleteQuestion,
  addRecording, listRecordings, deleteRecording, exportBackup, exportAll, importAll,
} = await import('../src/data/storage.js');

const audioOf = (...bytes) => new Uint8Array(bytes).buffer;

test('questions keep text, sort by last change, and count recordings', async () => {
  const first = await createQuestion('ما معنى أن أعيش؟');
  const second = await createQuestion('لماذا أخاف من الفشل؟');
  await updateQuestion(second.id, { body: 'إجابة مكتوبة' });
  await addRecording({ question_id: first.id, audio: audioOf(1, 2, 3), mime: 'audio/mp4', duration_ms: 1500, transcript: 'كلام' });
  const list = await listQuestions();
  assert.equal(list[0].id, first.id, 'adding a recording touches the question');
  assert.equal(list.find((q) => q.id === first.id).recording_count, 1);
  assert.equal(list.find((q) => q.id === second.id).body, 'إجابة مكتوبة');
  assert.equal(list.find((q) => q.id === second.id).recording_count, 0);
});

test('recordings keep their audio bytes and can be deleted one by one', async () => {
  const question = await createQuestion('سؤال');
  const a = await addRecording({ question_id: question.id, audio: audioOf(9, 8), mime: 'audio/webm', duration_ms: 900 });
  await addRecording({ question_id: question.id, audio: audioOf(7), mime: 'audio/webm', duration_ms: 400 });
  let recordings = await listRecordings(question.id);
  assert.equal(recordings.length, 2);
  assert.deepEqual([...new Uint8Array(recordings.find((r) => r.id === a.id).audio)], [9, 8]);
  await deleteRecording(a.id);
  recordings = await listRecordings(question.id);
  assert.deepEqual(recordings.map((r) => r.duration_ms), [400]);
});

test('deleting a question removes its recordings only', async () => {
  const keep = await createQuestion('يبقى');
  const gone = await createQuestion('يُحذف');
  await addRecording({ question_id: keep.id, audio: audioOf(1), mime: 'audio/mp4', duration_ms: 1 });
  await addRecording({ question_id: gone.id, audio: audioOf(2), mime: 'audio/mp4', duration_ms: 1 });
  await deleteQuestion(gone.id);
  assert.ok(!(await listQuestions()).some((q) => q.id === gone.id));
  assert.equal((await listRecordings(gone.id)).length, 0);
  assert.equal((await listRecordings(keep.id)).length, 1);
});

test('v3 backup round trip restores questions and audio; v2 backup leaves them alone', async () => {
  const question = await createQuestion('سؤال النسخة');
  await addRecording({ question_id: question.id, audio: audioOf(4, 5, 6), mime: 'audio/mp4', duration_ms: 2000, transcript: 'نص' });
  const backup = JSON.parse(JSON.stringify(await exportBackup()));
  assert.equal(backup.version, 3);
  assert.ok(!('audio' in backup.recordings[0]));

  const v2 = JSON.parse(JSON.stringify(await exportAll()));
  await deleteQuestion(question.id);
  await importAll(backup);
  const [rec] = await listRecordings(question.id);
  assert.deepEqual([...new Uint8Array(rec.audio)], [4, 5, 6]);
  assert.equal(rec.transcript, 'نص');

  const before = (await listQuestions()).length;
  await importAll(v2);
  assert.equal((await listQuestions()).length, before);
});
