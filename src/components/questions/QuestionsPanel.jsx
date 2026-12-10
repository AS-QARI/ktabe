import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addRecording,
  deleteQuestion,
  deleteRecording,
  getQuestion,
  listQuestions,
  listRecordings,
  onTablesChange,
  updateQuestion,
} from '../../data/storage';
import { recorderSupported, useVoiceRecorder } from './useVoiceRecorder';
import { TrashIcon } from '../ui/Icons';
import './QuestionsPanel.css';

const stampFmt = new Intl.DateTimeFormat('ar-u-ca-gregory-nu-latn', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function formatStamp(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : stampFmt.format(date);
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function autoSize(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

/** «أسئلة وجودية»: قائمة الأسئلة، أو سؤال مفتوح بإجابته وتسجيلاته. */
export default function QuestionsPanel({ openId, onOpen, onClose, onCreate }) {
  return openId
    ? <QuestionDetail key={openId} id={openId} onDeleted={onClose} />
    : <QuestionsList onOpen={onOpen} onCreate={onCreate} />;
}

function QuestionsList({ onOpen, onCreate }) {
  const [questions, setQuestions] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      setQuestions(await listQuestions());
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
    return onTablesChange(['questions', 'recordings'], load);
  }, [load]);

  if (error) {
    return (
      <div className="error-banner">
        <span>تعذّر تحميل الأسئلة</span>
        <button type="button" onClick={load}>أعد المحاولة</button>
      </div>
    );
  }
  if (questions === null) return <div className="inline-loading"><div className="spinner" /></div>;

  if (questions.length === 0) {
    return (
      <button type="button" className="empty-note-card" onClick={onCreate}>
        <span>أسئلة وجودية</span>
        <strong>اكتب أول سؤال يشغل بالك</strong>
        <p>سجّل إجابتك بصوتك، وتنكتب كلماتك تحتها، وترجع تسمعها متى ما حبيت.</p>
      </button>
    );
  }

  return questions.map((question) => {
    const firstLine = question.body.split('\n').find((line) => line.trim()) ?? '';
    return (
      <button key={question.id} type="button" className="note-card question-card" onClick={() => onOpen(question.id)}>
        <span className="note-card-index">سؤال</span>
        <strong>{question.title.trim() || 'سؤال بلا عنوان'}</strong>
        <p>{firstLine || 'لا توجد إجابة بعد — افتح السؤال وسجّل صوتك.'}</p>
        <span className="note-card-meta">
          {question.recording_count > 0 ? `${question.recording_count} تسجيل · ` : ''}
          آخر تعديل {formatStamp(question.updated_at)}
        </span>
      </button>
    );
  });
}

function QuestionDetail({ id, onDeleted }) {
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [recordings, setRecordings] = useState([]);
  const [saveState, setSaveState] = useState('saved');
  const recorder = useVoiceRecorder();
  const titleRef = useRef(null);
  const bodyRef = useRef(null);
  const pending = useRef({});
  const saveTimer = useRef(null);

  const flush = useCallback(async () => {
    clearTimeout(saveTimer.current);
    const patch = pending.current;
    if (!Object.keys(patch).length) return;
    pending.current = {};
    try {
      await updateQuestion(id, patch);
      setSaveState('saved');
    } catch {
      setSaveState('error');
    }
  }, [id]);

  const queueSave = (patch) => {
    pending.current = { ...pending.current, ...patch };
    setSaveState('saving');
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 600);
  };

  // النص يُحمَّل مرة واحدة فقط: إعادة تحميله عند كل حفظ تُرجع المؤشر أثناء الكتابة.
  useEffect(() => {
    let cancelled = false;
    getQuestion(id).then((question) => {
      if (cancelled) return;
      if (!question) {
        setMissing(true);
        return;
      }
      setTitle(question.title);
      setBody(question.body);
      setLoaded(true);
    });
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => () => { flush(); }, [flush]);

  const loadRecordings = useCallback(async () => {
    setRecordings(await listRecordings(id));
  }, [id]);

  useEffect(() => {
    loadRecordings();
    return onTablesChange(['recordings'], loadRecordings);
  }, [loadRecordings]);

  useEffect(() => {
    if (!loaded) return;
    autoSize(titleRef.current);
    autoSize(bodyRef.current);
    if (!title.trim()) titleRef.current?.focus();
    // التركيز التلقائي عند الفتح فقط
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  useEffect(() => { autoSize(bodyRef.current); }, [body]);

  const audioUrls = useMemo(
    () => new Map(recordings.map((rec) => [rec.id, URL.createObjectURL(new Blob([rec.audio], { type: rec.mime }))])),
    [recordings]
  );
  useEffect(() => () => audioUrls.forEach((url) => URL.revokeObjectURL(url)), [audioUrls]);

  const finishRecording = async () => {
    const result = await recorder.stop();
    if (!result) return;
    if (result.audio.byteLength === 0) {
      setSaveState('error');
      return;
    }
    try {
      await addRecording({
        question_id: id,
        audio: result.audio,
        mime: result.mime,
        duration_ms: result.durationMs,
        transcript: result.transcript,
      });
      if (result.transcript) {
        // النص الحالي من الحقل نفسه: قد يكون المستخدم كتب أثناء التسجيل.
        const current = bodyRef.current?.value ?? body;
        const nextBody = current.trim() ? `${current.trimEnd()}\n\n${result.transcript}` : result.transcript;
        setBody(nextBody);
        pending.current = { ...pending.current, body: nextBody };
        await flush();
      }
      navigator.vibrate?.(10);
    } catch {
      setSaveState('error');
    }
  };

  const removeRecording = async (rec) => {
    if (!window.confirm('حذف هذا التسجيل نهائيًا؟ النص المكتوب في الإجابة يبقى كما هو.')) return;
    await deleteRecording(rec.id);
  };

  const removeQuestion = async () => {
    if (!window.confirm('حذف السؤال وكل تسجيلاته نهائيًا؟ لا يمكن التراجع.')) return;
    recorder.cancel();
    clearTimeout(saveTimer.current);
    pending.current = {};
    await deleteQuestion(id);
    onDeleted();
  };

  if (missing) return <p className="question-hint">هذا السؤال غير موجود.</p>;
  if (!loaded) return <div className="inline-loading"><div className="spinner" /></div>;

  const recording = recorder.status === 'recording';
  const busy = recorder.status === 'starting' || recorder.status === 'stopping';

  return (
    <article className="question-detail">
      <textarea
        ref={titleRef}
        className="question-title-input"
        rows={1}
        value={title}
        placeholder="اكتب سؤالك الوجودي…"
        aria-label="السؤال"
        onChange={(event) => {
          setTitle(event.target.value);
          autoSize(event.target);
          queueSave({ title: event.target.value });
        }}
        onBlur={flush}
      />

      <section className={`question-recorder${recording ? ' is-recording' : ''}`} aria-label="تسجيل الإجابة">
        {recording || recorder.status === 'stopping' ? (
          <>
            <div className="question-recorder-live">
              <span className="question-rec-dot" aria-hidden="true" />
              <strong>{formatDuration(recorder.elapsedMs)}</strong>
              <span>{recorder.status === 'stopping' ? 'جارٍ الحفظ…' : 'أسمعك…'}</span>
            </div>
            <p className="question-live-text" aria-live="polite">
              {recorder.liveText || 'تكلّم بهدوء، وكلامك بيظهر هنا وأنت تتكلم.'}
            </p>
            <div className="question-recorder-actions">
              <button type="button" className="question-stop-btn" disabled={!recording} onClick={finishRecording}>
                إيقاف وحفظ
              </button>
              <button type="button" className="question-cancel-btn" disabled={!recording} onClick={recorder.cancel}>
                إلغاء
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="question-record-btn"
            disabled={busy || !recorderSupported()}
            onClick={recorder.start}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
              <rect x="9" y="2" width="6" height="12" rx="3" />
              <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" />
            </svg>
            {busy ? 'جارٍ تشغيل الميكروفون…' : 'سجّل إجابتك بصوتك'}
          </button>
        )}
        {!recorderSupported() && <p className="question-hint">التسجيل الصوتي غير مدعوم في هذا المتصفح.</p>}
        {recorder.error && <p className="question-error" role="alert">{recorder.error}</p>}
        {recorder.transcriptNote && <p className="question-hint" role="status">{recorder.transcriptNote}</p>}
      </section>

      <label className="question-label" htmlFor={`question-body-${id}`}>إجابتك مكتوبة</label>
      <textarea
        id={`question-body-${id}`}
        ref={bodyRef}
        className="question-body-input"
        rows={4}
        value={body}
        placeholder="كلامك المسجّل يُكتب هنا تلقائيًا، وتقدر تعدّله أو تكتب بيدك."
        onChange={(event) => {
          setBody(event.target.value);
          queueSave({ body: event.target.value });
        }}
        onBlur={flush}
      />
      <p className="question-hint">
        {saveState === 'saving' ? 'جارٍ الحفظ…' : saveState === 'error' ? 'لم يُحفظ — حاول مجددًا.' : 'محفوظ'}
      </p>

      {recordings.length > 0 && (
        <section className="question-recordings" aria-label="تسجيلاتك">
          <h3>تسجيلاتك <span>{recordings.length}</span></h3>
          {recordings.map((rec, index) => (
            <div key={rec.id} className="question-recording">
              <header>
                <strong>تسجيل {index + 1}</strong>
                <span>{formatStamp(rec.created_at)} · {formatDuration(rec.duration_ms)}</span>
                <button type="button" className="question-recording-delete" aria-label={`حذف تسجيل ${index + 1}`} onClick={() => removeRecording(rec)}>
                  <TrashIcon size={16} />
                </button>
              </header>
              <audio controls preload="metadata" src={audioUrls.get(rec.id)} />
              {rec.transcript && <p>{rec.transcript}</p>}
            </div>
          ))}
        </section>
      )}

      <button type="button" className="question-delete-btn" onClick={removeQuestion}>
        حذف السؤال
      </button>
    </article>
  );
}
