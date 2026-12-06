/**
 * Screenshot-ready sample data: three courses with five weeks of history, anchored to today.
 *
 * Removes every course and everything that belongs to courses (sessions, attendance, posts, polls,
 * summaries, assignments, submissions, events and stored files). User accounts and push subscriptions
 * are kept; missing sample students are created with the demo password.
 *
 *   npm run seed:showcase -w server
 */
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import mongoose, { type Types } from 'mongoose';
import { config } from './config.js';
import { connectDb } from './db.js';
import { POINTS_FOR } from './lib/assignments/review.js';
import { hashPassword } from './lib/auth.js';
import { YES_NO_OPTIONS } from './lib/polls.js';
import { addDays, localNow, weekdayOf } from './lib/time.js';
import { Assignment, Submission } from './models/Assignment.js';
import { Attendance } from './models/Attendance.js';
import { Course } from './models/Course.js';
import { CourseEvent } from './models/CourseEvent.js';
import { LessonSummary } from './models/LessonSummary.js';
import { Poll, PollResponse } from './models/Poll.js';
import { Post } from './models/Post.js';
import { Session } from './models/Session.js';
import { User } from './models/User.js';
import { DEMO_PASSWORD, LECTURER } from './seed-data.js';

// ───────────── helpers ─────────────

/** Deterministic randomness, so every run looks the same. */
let seed = 20261129;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a: number, b: number) => a + rand() * (b - a);
const int = (a: number, b: number) => Math.floor(between(a, b + 1));
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const shuffle = <T>(xs: readonly T[]) => [...xs].map((x) => [rand(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
const sample = <T>(xs: readonly T[], n: number) => shuffle(xs).slice(0, Math.max(0, Math.min(n, xs.length)));
const round1 = (n: number) => Math.round(n * 10) / 10;
const MIN = 60_000;
const HOUR = 60 * MIN;

const TZ = config.timeZone;
const NOW = new Date();
const TODAY = localNow(NOW, TZ).date;

/** A local date + "HH:MM" in the course time zone, as an instant. */
function at(date: string, time: string): Date {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const target = Date.UTC(y, mo - 1, d, h, mi);
  let t = target;
  for (let i = 0; i < 3; i++) {
    const l = localNow(new Date(t), TZ);
    const [ly, lmo, ld] = l.date.split('-').map(Number);
    const [lh, lmi] = l.time.split(':').map(Number);
    t -= Date.UTC(ly, lmo - 1, ld, lh, lmi) - target;
  }
  return new Date(t);
}

/** Saves with explicit createdAt/updatedAt (Mongoose would otherwise stamp "now"). */
async function put<T extends mongoose.Model<any>>(M: T, data: Record<string, unknown>, when: Date) {
  const doc = new M({ ...data, createdAt: when, updatedAt: when });
  await doc.save({ timestamps: false });
  return doc;
}

/** A small multi-line PDF (ASCII text), so downloads open as real documents. */
function makePdf(lines: string[]): Buffer {
  const wrapped = lines.flatMap((l) => {
    const out: string[] = [];
    let cur = '';
    for (const w of l.split(' ')) {
      if ((cur + ' ' + w).trim().length > 88) {
        out.push(cur.trim());
        cur = w;
      } else cur += ' ' + w;
    }
    out.push(cur.trim());
    return out;
  });
  const esc = (s: string) => s.replace(/[()\\]/g, '\\$&').replace(/[^\x20-\x7e]/g, '');
  const stream = `BT /F1 11 Tf 15 TL 60 750 Td ${wrapped.slice(0, 48).map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A minimal ZIP (stored, no compression). */
async function makeZip(entries: Record<string, string>): Promise<Buffer> {
  const { crc32 } = await import('node:zlib');
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ───────────── people ─────────────

const FIRST = ['דנה', 'רון', 'נועה', 'איתי', 'מאיה', 'עומר', 'שירה', 'יונתן', 'תמר', 'אמיר', 'ליאור', 'הילה', 'אורי', 'רותם', 'גל', 'עדי', 'נדב', 'יעלי', 'אביב', 'מיכל', 'דניאל', 'אלה', 'בן', 'שקד', 'עידו', 'ליה', 'אריאל', 'רוני', 'יובל', 'אגם', 'תומר', 'שני', 'נוי', 'אלון', 'הדר', 'ענבל', 'איתמר', 'ספיר', 'אסף', 'טל', 'מעיין', 'שחר', 'רז', 'עלמה', 'ניר', 'ליהי', 'אופיר', 'קרן'];
const LAST = ['כהן', 'לוי', 'מזרחי', 'פרץ', 'ביטון', 'דהן', 'אזולאי', 'פרידמן', 'שפירא', 'חדד', 'אברהם', 'גבאי', 'אוחיון', 'יוסף', 'קליין', 'רוזן', 'בן דוד', 'שלום', 'וקנין', 'אדלר', 'גולן', 'סויסה', 'טל', 'חזן', 'נחום', 'ברק', 'עמר', 'זילברמן', 'אשכנזי', 'מלכה', 'קורן', 'דוד', 'פישר', 'שמעוני', 'אלמוג', 'רביבו', 'הלוי', 'אורן', 'בר', 'סלע', 'נגר', 'גרוס', 'ששון', 'כץ', 'מנסור', 'לנדאו', 'אילון', 'שושן'];
const STUDENT_COUNT = 48;
/** On the roster but never signed up (shown as such; attendance only by manual marking). */
const NOT_SIGNED_UP = new Set([11, 24, 38, 45]);
/** Students who come rarely (they appear under "needs attention" in the mandatory course). */
const LOW_ATTENDANCE = new Set([14, 22, 31]);

const people = Array.from({ length: STUDENT_COUNT }, (_, i) => ({
  n: i + 1,
  email: `student${i + 1}@demo.test`,
  firstName: FIRST[i],
  lastName: LAST[i],
  attendance: LOW_ATTENDANCE.has(i + 1) ? between(0.45, 0.62) : i === 0 ? 0.97 : between(0.82, 0.98),
  skill: i === 0 ? 0.8 : between(0.55, 0.98),
}));
type Person = (typeof people)[number] & { id?: Types.ObjectId };

// ───────────── course content ─────────────

const ARIEL = { lat: 32.10398, lng: 35.20756 };

interface CourseSpec {
  key: string;
  name: string;
  roster: number[]; // student numbers
  required: boolean;
  slots: { id: string; weekday: number; start: string; end: string; title: string; place: string }[];
}

const COURSES: CourseSpec[] = [
  {
    key: 'se',
    name: 'הנדסת תוכנה',
    roster: Array.from({ length: 36 }, (_, i) => i + 1),
    required: true,
    slots: [
      { id: 'lec', weekday: 0, start: '08:30', end: '10:00', title: 'הרצאה', place: 'בניין 3, חדר 101' },
      { id: 'tut', weekday: 2, start: '12:00', end: '13:00', title: 'תרגול', place: 'בניין 3, חדר 7' },
    ],
  },
  {
    key: 'ds',
    name: 'מבני נתונים',
    roster: Array.from({ length: 30 }, (_, i) => i + 5),
    required: true,
    slots: [
      { id: 'lec', weekday: 0, start: '14:00', end: '16:00', title: 'הרצאה', place: 'בניין 26, אולם 2' },
      { id: 'tut', weekday: 3, start: '10:00', end: '11:00', title: 'תרגול', place: 'בניין 26, חדר 14' },
    ],
  },
  {
    key: 'ai',
    name: 'מבוא לבינה מלאכותית',
    roster: [1, 2, 3, ...Array.from({ length: 21 }, (_, i) => i + 13)],
    required: false,
    slots: [{ id: 'lec', weekday: 4, start: '16:00', end: '18:00', title: 'הרצאה', place: 'בניין 3, חדר 205' }],
  },
];

const weekday = weekdayOf(TODAY);
const SEMESTER_START = addDays(TODAY, -weekday - 35); // a Sunday, five weeks ago
const SEMESTER_END = addDays(SEMESTER_START, 13 * 7 - 1);

// ───────────── run ─────────────

console.log(`Target database: ${config.mongoUri.replace(/\/\/[^@]*@/, '//***@')}`);
await connectDb(config.mongoUri);

// 1. Remove courses and everything that belongs to them.
await Promise.all([
  Course.deleteMany({}),
  Session.deleteMany({}),
  Attendance.deleteMany({}),
  Post.deleteMany({}),
  Poll.deleteMany({}),
  PollResponse.deleteMany({}),
  LessonSummary.deleteMany({}),
  Assignment.deleteMany({}),
  Submission.deleteMany({}),
  CourseEvent.deleteMany({}),
]);
for (const dir of [config.submissionsDir, config.mediaDir]) {
  await mkdir(dir, { recursive: true });
  for (const f of await readdir(dir)) await rm(path.join(dir, f), { recursive: true, force: true });
}

// 2. Accounts: keep existing ones (and their passwords), create the missing ones.
const passwordHash = await hashPassword(DEMO_PASSWORD);
let lecturer = await User.findOne({ email: LECTURER.email });
if (!lecturer) lecturer = await User.create({ ...LECTURER, passwordHash, role: 'lecturer' });
const users = new Map<number, Types.ObjectId>();
for (const p of people as Person[]) {
  if (NOT_SIGNED_UP.has(p.n)) {
    await User.deleteOne({ email: p.email, role: 'student' });
    continue;
  }
  const u = await User.findOneAndUpdate(
    { email: p.email },
    { $set: { firstName: p.firstName, lastName: p.lastName }, $setOnInsert: { passwordHash, role: 'student' } },
    { upsert: true, returnDocument: 'after' },
  );
  users.set(p.n, u._id);
  p.id = u._id;
}
const person = (n: number) => people[n - 1] as Person;
const signedUp = (ns: number[]) => ns.filter((n) => users.has(n));

const courseIds: Record<string, Types.ObjectId> = {};
const sessionsBy: Record<string, { id: Types.ObjectId; date: string; slot: string; startsAt: Date; endsAt: Date; present: number[] }[]> = {};

// 3. Courses, sessions and attendance.
for (const spec of COURSES) {
  const course = await put(
    Course,
    {
      name: spec.name,
      lecturerId: lecturer._id,
      roster: spec.roster.map((n) => ({ email: person(n).email, firstName: person(n).firstName, lastName: person(n).lastName })),
      defaultRadiusM: 20,
      attendanceRequired: spec.required,
      schedule: spec.slots,
      semesterStart: SEMESTER_START,
      semesterEnd: SEMESTER_END,
      joinOpen: false,
    },
    at(SEMESTER_START, '08:00'),
  );
  courseIds[spec.key] = course._id;
  sessionsBy[spec.key] = [];

  for (let d = SEMESTER_START; d <= TODAY; d = addDays(d, 1)) {
    for (const slot of spec.slots.filter((s) => s.weekday === weekdayOf(d))) {
      const startsAt = new Date(at(d, slot.start).getTime() + int(3, 8) * MIN);
      const endsAt = new Date(startsAt.getTime() + 15 * MIN);
      if (endsAt > NOW) continue;
      const week = Math.floor((at(d, '12:00').getTime() - at(SEMESTER_START, '12:00').getTime()) / (7 * 24 * HOUR));
      const mood = slot.id === 'tut' ? -0.06 : 0; // tutorials are a bit emptier
      const dip = week === 3 ? -0.05 : 0; // a quieter week mid-semester
      const session = await put(
        Session,
        {
          courseId: course._id,
          center: { type: 'Point', coordinates: [ARIEL.lng + between(-0.0002, 0.0002), ARIEL.lat + between(-0.0002, 0.0002)] },
          centerAccuracyM: round1(between(8, 18)),
          radiusM: 20,
          startsAt,
          endsAt,
          status: 'closed',
        },
        startsAt,
      );
      const present: number[] = [];
      const records = [];
      for (const n of spec.roster) {
        const p = person(n);
        const isToday = d === TODAY;
        if (!(rand() < p.attendance + mood + dip || (n === 1 && isToday))) continue;
        const uid = users.get(n);
        const manual = !uid || rand() < 0.05;
        if (!uid && rand() > 0.6) continue; // not signed up: marked by hand only some of the time
        present.push(n);
        records.push({
          sessionId: session._id,
          email: p.email,
          studentId: uid,
          present: true,
          checkedInAt: new Date(startsAt.getTime() + int(0, 11) * MIN + int(0, 59) * 1000),
          ...(manual ? { source: 'manual' } : { source: 'gps', distanceM: round1(between(2, 17)), accuracyM: round1(between(4, 22)) }),
        });
      }
      await Attendance.insertMany(records);
      sessionsBy[spec.key].push({ id: session._id, date: d, slot: slot.id, startsAt, endsAt, present });
    }
  }
}

const lastOf = (key: string, slot: string, back = 0) => sessionsBy[key].filter((s) => s.slot === slot).slice(-1 - back)[0];

// 4. Questions and suggestions.
interface PostSpec {
  course: string;
  kind: 'question' | 'suggestion';
  text: string;
  votes: number;
  session?: { slot: string; back: number };
  daysAgo?: number;
  anonymous?: boolean;
  reply?: string;
  answered?: boolean;
  pinned?: boolean;
}
const POSTS: PostSpec[] = [
  // Today's lecture
  { course: 'se', kind: 'question', text: 'בדיאגרמת רצף, מתי משתמשים בחץ מקווקו ומתי בחץ רגיל?', votes: 14, session: { slot: 'lec', back: 0 } },
  { course: 'se', kind: 'question', text: 'אפשר לראות דוגמה ל-SRS מלא של פרויקט מהשנה שעברה?', votes: 11, session: { slot: 'lec', back: 0 }, anonymous: true },
  { course: 'se', kind: 'question', text: 'צריך לכתוב ב-SoW גם הערכת עלויות אם הפרויקט לא בתשלום?', votes: 7, session: { slot: 'lec', back: 0 }, reply: 'כן, בקצרה: מה נדרש כדי לבנות ולהריץ את המערכת. אם הכול חינמי, כתבו את זה במפורש בסעיף האילוצים.' },
  { course: 'se', kind: 'suggestion', text: 'אפשר להעלות את השקפים לפני ההרצאה? הרבה יותר קל לרשום הערות עליהם', votes: 19, session: { slot: 'lec', back: 0 } },
  // Earlier
  { course: 'se', kind: 'question', text: 'בתרגיל 1, כמה תרחישי שימוש צריך לפחות?', votes: 23, daysAgo: 19, pinned: true, reply: 'לפחות חמישה תרחישים מרכזיים, ולכל אחד לפחות זרימה חלופית אחת.' },
  { course: 'se', kind: 'question', text: 'מה ההבדל בין use case ל-user story? זה נשמע כמו אותו דבר', votes: 17, session: { slot: 'lec', back: 2 }, reply: 'סיפור משתמש קצר ומתאר צורך מנקודת המבט של המשתמש. תרחיש שימוש מפרט את כל הזרימה, כולל זרימות חלופיות ותנאים מוקדמים. נראה דוגמה בתרגול.' },
  { course: 'se', kind: 'question', text: 'איך מחליטים מה נכנס לדרישות לא פונקציונליות?', votes: 9, session: { slot: 'lec', back: 1 }, reply: 'כל מה שמתאר איך המערכת צריכה להתנהג ולא מה היא עושה: ביצועים, אבטחה, זמינות, נגישות. שאלו את עצמכם "איך נבדוק את זה?".' },
  { course: 'se', kind: 'question', text: 'מה ההבדל בין aggregation ל-composition בדיאגרמת מחלקות?', votes: 12, daysAgo: 3 },
  { course: 'se', kind: 'suggestion', text: 'יהיה נחמד לקבל תרגיל חזרה לפני הבוחן', votes: 22, daysAgo: 4 },
  { course: 'se', kind: 'question', text: 'לא ברור לי למה צריך גם דיאגרמת רצף וגם דיאגרמת פעילות', votes: 6, daysAgo: 2, anonymous: true },
  { course: 'se', kind: 'suggestion', text: 'אולי להקליט גם את התרגולים, כמו את ההרצאות?', votes: 15, daysAgo: 12, reply: 'רעיון טוב. מעכשיו גם התרגולים מוקלטים, והסיכומים שלהם יופיעו בלשונית הסיכומים.' },
  { course: 'se', kind: 'question', text: 'מותר להגיש את תרגיל 2 בזוגות?', votes: 8, daysAgo: 6, reply: 'לא, ההגשה אישית. מותר להתייעץ, אבל כל אחד כותב ומגיש בעצמו.' },
  { course: 'ds', kind: 'question', text: 'מה הסיבוכיות של מחיקה מרשימה מקושרת דו-כיוונית כשיש מצביע לצומת?', votes: 10, session: { slot: 'lec', back: 0 }, reply: 'O(1): מעדכנים את המצביעים של השכנים, בלי לחפש.' },
  { course: 'ds', kind: 'question', text: 'אפשר עוד דוגמה לסיבוב כפול בעץ AVL?', votes: 16, daysAgo: 1 },
  { course: 'ds', kind: 'suggestion', text: 'להוסיף שעת קבלה לפני הבוחן', votes: 13, daysAgo: 2 },
  { course: 'ds', kind: 'question', text: 'למה טבלת גיבוב היא O(n) במקרה הגרוע?', votes: 7, daysAgo: 4, anonymous: true },
  { course: 'ai', kind: 'question', text: 'האם היוריסטיקה חייבת להיות קבילה כדי ש-A* ימצא את המסלול הקצר?', votes: 9, daysAgo: 3, reply: 'כן, עם היוריסטיקה קבילה (שלא מעריכה יותר מדי) A* מוצא מסלול אופטימלי.' },
  { course: 'ai', kind: 'suggestion', text: 'אפשר לקבל את קוד הדוגמאות מההרצאה?', votes: 11, daysAgo: 2 },
];
for (const [i, p] of POSTS.entries()) {
  const spec = COURSES.find((c) => c.key === p.course)!;
  const s = p.session ? lastOf(p.course, p.session.slot, p.session.back) : undefined;
  const when = s ? new Date(s.startsAt.getTime() + int(10, 70) * MIN) : at(addDays(TODAY, -(p.daysAgo ?? 1)), `${String(int(9, 21)).padStart(2, '0')}:${String(int(0, 59)).padStart(2, '0')}`);
  if (when > NOW) continue;
  const pool = signedUp(s ? s.present : spec.roster);
  const author = pick(pool);
  const voters = sample(pool.filter((n) => n !== author), p.votes).map((n) => users.get(n)!);
  await put(
    Post,
    {
      courseId: courseIds[p.course],
      sessionId: s?.id,
      authorId: users.get(author),
      clientId: `showcase-${i}`,
      kind: p.kind,
      text: p.text,
      anonymous: !!p.anonymous,
      voterIds: voters,
      status: p.reply || p.answered ? 'answered' : 'open',
      pinned: !!p.pinned,
      hidden: false,
      ...(p.reply ? { reply: { text: p.reply, at: new Date(Math.min(NOW.getTime(), when.getTime() + int(1, 20) * HOUR)) } } : {}),
    },
    when,
  );
}

// 5. Polls with answers.
interface PollSpec {
  course: string;
  session: { slot: string; back: number };
  question: string;
  type: 'choice' | 'yesno' | 'scale' | 'text';
  options?: string[];
  multiple?: boolean;
  correct?: string[];
  weights?: number[]; // per option (choice / yesno) or per value 1..5 (scale)
  texts?: string[];
}
const POLLS: PollSpec[] = [
  { course: 'se', session: { slot: 'lec', back: 0 }, question: 'הבנתם מתי משתמשים בדיאגרמת רצף?', type: 'yesno', weights: [0.78, 0.22] },
  {
    course: 'se',
    session: { slot: 'lec', back: 0 },
    question: 'איזה חץ מתאר הודעת חזרה (return) בדיאגרמת רצף?',
    type: 'choice',
    options: ['חץ מלא עם ראש סגור', 'חץ מקווקו', 'חץ עם ראש פתוח', 'קו בלי ראש'],
    correct: ['o2'],
    weights: [0.14, 0.68, 0.13, 0.05],
  },
  { course: 'se', session: { slot: 'lec', back: 1 }, question: 'איך הקצב של השיעור?', type: 'scale', weights: [0.04, 0.12, 0.38, 0.33, 0.13] },
  {
    course: 'se',
    session: { slot: 'lec', back: 1 },
    question: 'אילו מהבאים הם דרישות לא פונקציונליות?',
    type: 'choice',
    multiple: true,
    options: ['זמן תגובה קצר', 'התחברות עם סיסמה', 'תמיכה בעברית מימין לשמאל', 'ייצוא לאקסל', 'זמינות גבוהה'],
    correct: ['o1', 'o3', 'o5'],
    weights: [0.85, 0.2, 0.62, 0.15, 0.8],
  },
  {
    course: 'se',
    session: { slot: 'tut', back: 0 },
    question: 'מה הנושא שהכי לא ברור לכם עד עכשיו?',
    type: 'text',
    texts: ['זרימות חלופיות', 'ההבדל בין include ל-extend', 'דרישות לא פונקציונליות', 'איך לכתוב SoW', 'דיאגרמות רצף', 'מה נכנס ל-SRS ומה לא', 'מתי use case ומתי user story', 'ניסוח דרישות שאפשר לבדוק', 'סדר הפרקים ב-SRS', 'קשרים בין מחלקות'],
  },
  { course: 'ds', session: { slot: 'lec', back: 0 }, question: 'מה הסיבוכיות של חיפוש בעץ AVL?', type: 'choice', options: ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)'], correct: ['o2'], weights: [0.03, 0.84, 0.1, 0.03] },
  { course: 'ds', session: { slot: 'lec', back: 1 }, question: 'הבנתם את הסיבוב הכפול?', type: 'yesno', weights: [0.55, 0.45] },
  { course: 'ai', session: { slot: 'lec', back: 0 }, question: 'איך הקצב של השיעור?', type: 'scale', weights: [0.03, 0.1, 0.42, 0.35, 0.1] },
];
for (const p of POLLS) {
  const s = lastOf(p.course, p.session.slot, p.session.back);
  if (!s) continue;
  const options = p.type === 'yesno' ? YES_NO_OPTIONS : (p.options ?? []).map((text, i) => ({ id: `o${i + 1}`, text }));
  const openedAt = new Date(s.startsAt.getTime() + int(20, 60) * MIN);
  const closedAt = new Date(openedAt.getTime() + int(2, 4) * MIN);
  const poll = await put(
    Poll,
    {
      courseId: courseIds[p.course],
      question: p.question,
      type: p.type,
      multiple: !!p.multiple,
      options,
      correctOptionIds: p.correct ?? [],
      audience: 'roster',
      showTextOnScreen: true,
      status: 'closed',
      resultsRevealed: true,
      sessionId: s.id,
      openedAt,
      closedAt,
    },
    openedAt,
  );
  let respondents = sample(signedUp(s.present), Math.round(signedUp(s.present).length * between(0.82, 0.95)));
  if (s.present.includes(1) && !respondents.includes(1)) respondents = [1, ...respondents.slice(1)]; // Dana answers, for the student screenshots
  const responses = respondents.map((n, i) => {
    const base = { pollId: poll._id, email: person(n).email, studentId: users.get(n) };
    if (p.type === 'text') return { ...base, text: p.texts![i % p.texts!.length] };
    if (p.type === 'scale') {
      let r = rand();
      const v = p.weights!.findIndex((w) => (r -= w) < 0);
      return { ...base, value: (v < 0 ? 3 : v) + 1 };
    }
    if (p.multiple) {
      const chosen = options.filter((_, k) => rand() < p.weights![k]).map((o) => o.id);
      return { ...base, optionIds: chosen.length ? chosen : [options[0].id] };
    }
    let r = rand();
    const k = p.weights!.findIndex((w) => (r -= w) < 0);
    return { ...base, optionIds: [options[k < 0 ? 0 : k].id] };
  });
  await PollResponse.insertMany(responses);
}
// A poll prepared ahead of the next lesson
await put(
  Poll,
  { courseId: courseIds.se, question: 'כמה אתם מרגישים מוכנים לבוחן?', type: 'scale', options: [], status: 'draft', audience: 'roster' },
  NOW,
);

// 6. Lesson summaries.
interface SummarySpec {
  course: string;
  session: { slot: string; back: number };
  title: string;
  status: 'published' | 'draft';
  overview: string;
  topics: { at: number; title: string; points: string[] }[];
  concepts: [string, string][];
  reminders: string[];
  confusion: string[];
  reviewQuestions: string[];
}
const SUMMARIES: SummarySpec[] = [
  {
    course: 'se',
    session: { slot: 'lec', back: 0 },
    title: 'דיאגרמות רצף ודיאגרמות מחלקה',
    status: 'published',
    overview:
      'השיעור עבר מתיאור הדרישות לתיאור המבנה וההתנהגות של המערכת. ראינו איך דיאגרמת מחלקות מתארת את הישויות והקשרים ביניהן, ואיך דיאגרמת רצף מתארת את סדר ההודעות בין אובייקטים בתרחיש אחד. בסוף בנינו יחד את דיאגרמת הרצף של תרחיש "סטודנט מסמן נוכחות".',
    topics: [
      { at: 120, title: 'למה צריך מודלים', points: ['מודל הוא הפשטה שמתמקדת בהיבט אחד של המערכת', 'מבני (מחלקות) מול התנהגותי (רצף, פעילות)'] },
      { at: 840, title: 'דיאגרמת מחלקות', points: ['מחלקה: שם, שדות ופעולות', 'קשרים: association, aggregation, composition, inheritance', 'ריבוי (multiplicity) בכל צד של הקשר'] },
      { at: 2280, title: 'דיאגרמת רצף', points: ['קווי חיים (lifelines) לכל משתתף', 'הודעה סינכרונית: חץ מלא; הודעת חזרה: חץ מקווקו', 'בלוקים alt ו-loop לתנאים וללולאות'] },
      { at: 3900, title: 'דוגמה: סימון נוכחות', points: ['סטודנט, אפליקציה, שרת, מסד נתונים', 'בדיקת טווח לפני רישום הנוכחות', 'זרימה חלופית כשהמיקום לא מדויק'] },
    ],
    concepts: [
      ['Composition', 'קשר "חלק משלם" שבו החלק לא קיים בלי השלם (חדר בתוך בניין).'],
      ['Aggregation', 'קשר "חלק משלם" חלש: החלק יכול להתקיים גם בלעדיו (סטודנט בקורס).'],
      ['Lifeline', 'הקו האנכי של משתתף בדיאגרמת רצף, שעליו מסודרות ההודעות לפי הזמן.'],
      ['Multiplicity', 'כמה מופעים של מחלקה אחת קשורים למופע אחד של השנייה, למשל 1 ל-*.'],
    ],
    reminders: ['תרגיל 2 (דיאגרמות מחלקה ורצף) להגשה עד יום חמישי', 'בוחן אמצע בעוד שבוע וחצי, בשעת התרגול'],
    confusion: ['ההבדל בין aggregation ל-composition', 'מתי משתמשים בחץ מקווקו'],
    reviewQuestions: ['מה ההבדל בין aggregation ל-composition? תנו דוגמה לכל אחד.', 'אילו בלוקים בדיאגרמת רצף מתארים תנאי ולולאה?', 'שרטטו דיאגרמת רצף לתרחיש "סטודנט שולח שאלה בפיד".'],
  },
  {
    course: 'se',
    session: { slot: 'lec', back: 1 },
    title: 'דרישות לא פונקציונליות ומסמך SRS',
    status: 'published',
    overview:
      'השיעור עסק בדרישות שמתארות איך המערכת צריכה להתנהג: ביצועים, אבטחה, פרטיות, זמינות ונגישות. ראינו איך מנסחים דרישה שאפשר לבדוק, ואיך בנוי מסמך SRS לפי התקן, מהמבוא ועד מטריצת העקיבות.',
    topics: [
      { at: 60, title: 'פונקציונלי מול לא פונקציונלי', points: ['"מה" המערכת עושה מול "איך" היא עושה את זה', 'דרישה לא פונקציונלית חלה בדרך כלל על כל המערכת'] },
      { at: 1500, title: 'ניסוח דרישה שאפשר לבדוק', points: ['להימנע ממילים כמו "מהיר" או "נוח" בלי מדד', 'כל דרישה עם מזהה ועדיפות'] },
      { at: 3000, title: 'מבנה מסמך SRS', points: ['מבוא, תיאור כללי, דרישות, ממשקים', 'עקיבות מדרישה לתרחיש ולבדיקה'] },
    ],
    concepts: [
      ['SRS', 'מסמך מפרט דרישות התוכנה: מה המערכת חייבת לעשות ובאילו תנאים.'],
      ['Traceability', 'הקשר בין דרישה לתרחיש, לרכיב ולבדיקה שמוודאת אותה.'],
      ['MoSCoW', 'שיטת עדיפויות: Must, Should, Could, Won\u0027t.'],
    ],
    reminders: ['תרגיל 1 הוחזר עם ציונים ומשוב'],
    confusion: ['איך מנסחים דרישת ביצועים בלי מספרים מדויקים'],
    reviewQuestions: ['תנו שתי דוגמאות לדרישה לא פונקציונלית וכתבו איך תבדקו כל אחת.', 'למה חשובה מטריצת עקיבות?'],
  },
  {
    course: 'se',
    session: { slot: 'lec', back: 2 },
    title: 'תרחישי שימוש וסיפורי משתמש',
    status: 'published',
    overview: 'הכרנו את השחקנים במערכת ואת תרחישי השימוש שלהם. ראינו איך כותבים תרחיש מלא עם תנאים מוקדמים, זרימה ראשית וזרימות חלופיות, ומה ההבדל בינו לבין סיפור משתמש.',
    topics: [
      { at: 90, title: 'שחקנים', points: ['שחקן ראשי ושחקן משני', 'מערכת חיצונית היא גם שחקן'] },
      { at: 1200, title: 'תרחיש שימוש מלא', points: ['טריגר, תנאי קדם ותנאי סיום', 'זרימה ראשית ממוספרת', 'זרימות חלופיות לכל צעד שיכול להיכשל'] },
      { at: 2700, title: 'סיפורי משתמש', points: ['"בתור..., אני רוצה..., כדי ש..."', 'קריטריוני קבלה'] },
    ],
    concepts: [
      ['Use case', 'תיאור של אינטראקציה שלמה בין שחקן למערכת להשגת מטרה.'],
      ['User story', 'תיאור קצר של צורך מנקודת המבט של המשתמש.'],
    ],
    reminders: ['תרגיל 1 להגשה עד סוף השבוע'],
    confusion: ['ההבדל בין include ל-extend'],
    reviewQuestions: ['מה ההבדל בין תרחיש שימוש לסיפור משתמש?', 'כתבו זרימה חלופית לתרחיש "התחברות".'],
  },
  {
    course: 'ds',
    session: { slot: 'lec', back: 0 },
    title: 'עצי AVL וסיבובים',
    status: 'published',
    overview: 'השיעור הציג עצי AVL: עצי חיפוש בינאריים ששומרים על איזון אחרי כל הכנסה ומחיקה. ראינו את ארבעת מקרי חוסר האיזון ואת הסיבובים שמתקנים אותם.',
    topics: [
      { at: 180, title: 'גורם האיזון', points: ['ההפרש בין גובה תת-העץ השמאלי לימני', 'בעץ AVL הוא תמיד בין 1- ל-1'] },
      { at: 1800, title: 'סיבובים', points: ['סיבוב ימינה ושמאלה', 'סיבוב כפול במקרים LR ו-RL'] },
      { at: 4200, title: 'סיבוכיות', points: ['גובה העץ O(log n)', 'חיפוש, הכנסה ומחיקה ב-O(log n)'] },
    ],
    concepts: [
      ['Balance factor', 'גובה תת-העץ השמאלי פחות גובה הימני.'],
      ['Rotation', 'שינוי מקומי במבנה העץ שמשמר את סדר החיפוש ומתקן את האיזון.'],
    ],
    reminders: ['תרגיל 1 (רשימות מקושרות) ייבדק עד השבוע הבא'],
    confusion: ['מתי צריך סיבוב כפול'],
    reviewQuestions: ['הכניסו את 30, 20, 25 לעץ AVL ריק. איזה סיבוב נדרש?', 'למה גובה עץ AVL הוא O(log n)?'],
  },
  {
    course: 'ds',
    session: { slot: 'tut', back: 0 },
    title: 'תרגול: טבלאות גיבוב',
    status: 'draft',
    overview: 'בתרגול פתרנו שאלות על טבלאות גיבוב עם שרשור ועם בדיקה לינארית, וחישבנו את מקדם העומס.',
    topics: [{ at: 120, title: 'פונקציות גיבוב', points: ['פיזור אחיד', 'התנגשויות'] }, { at: 1500, title: 'שרשור מול בדיקה לינארית', points: ['מקדם עומס', 'הגדלת הטבלה'] }],
    concepts: [['Load factor', 'מספר האיברים חלקי גודל הטבלה.']],
    reminders: [],
    confusion: ['למה המקרה הגרוע הוא O(n)'],
    reviewQuestions: ['מה קורה לזמן החיפוש כשמקדם העומס גדל?'],
  },
  {
    course: 'ai',
    session: { slot: 'lec', back: 0 },
    title: 'חיפוש A* והיוריסטיקות',
    status: 'published',
    overview: 'השיעור עסק בחיפוש מיודע. ראינו את אלגוריתם A*, שמשלב את מחיר המסלול שעברנו עם הערכה של הדרך שנשארה, ודיברנו על היוריסטיקות קבילות ועקביות.',
    topics: [
      { at: 240, title: 'חיפוש מיודע', points: ['פונקציית הערכה f(n) = g(n) + h(n)', 'השוואה לחיפוש לרוחב'] },
      { at: 2400, title: 'היוריסטיקות', points: ['קבילות: לא מעריכה יותר מהמחיר האמיתי', 'עקביות'] },
    ],
    concepts: [['Admissible heuristic', 'היוריסטיקה שלעולם לא מעריכה יותר מהמחיר האמיתי ליעד.']],
    reminders: ['תרגיל 1 ייפתח בשבוע הבא'],
    confusion: ['ההבדל בין קבילות לעקביות'],
    reviewQuestions: ['למה מרחק מנהטן קביל בבעיית ה-8-puzzle?'],
  },
];
for (const s of SUMMARIES) {
  const session = lastOf(s.course, s.session.slot, s.session.back);
  if (!session) continue;
  const segs = s.topics.flatMap((t, i) => {
    const next = s.topics[i + 1]?.at ?? t.at + 1200;
    return [
      { start: t.at, end: t.at + 40, text: `נעבור עכשיו ל${t.title}.` },
      ...t.points.map((p, k) => ({ start: t.at + 60 + k * Math.floor((next - t.at - 60) / (t.points.length + 1)), end: t.at + 100 + k * 120, text: p })),
    ];
  });
  const created = new Date(session.endsAt.getTime() + 40 * MIN);
  await put(
    LessonSummary,
    {
      courseId: courseIds[s.course],
      sessionId: session.id,
      date: session.date,
      title: s.title,
      source: 'upload',
      sourceName: `lesson-${session.date}.mp4`,
      status: s.status,
      progress: 100,
      transcript: segs,
      content: {
        overview: s.overview,
        topics: s.topics,
        concepts: s.concepts.map(([term, definition]) => ({ term, definition })),
        reminders: s.reminders,
        confusion: s.confusion,
        reviewQuestions: s.reviewQuestions,
      },
      ...(s.status === 'published' ? { publishedAt: new Date(Math.min(NOW.getTime(), created.getTime() + 20 * MIN)) } : {}),
    },
    created > NOW ? NOW : created,
  );
}

// 7. Assignments, submissions, AI reviews and grades.
type Met = 'yes' | 'partial' | 'no';
/** How easy each criterion is for the class (shifts the verdicts). */
const EASE: Record<string, number> = { fr: 0.14, nfr: 0.02, uc: -0.08, style: 0.08, class: 0.06, seq: -0.04, consistency: 0, correct: 0.06, complexity: -0.04, tests: -0.1 };
interface CriterionSpec {
  id: string;
  title: string;
  description: string;
  points: number;
  feedback: Record<Met, string[]>;
  suggestion: Record<Met, string>;
  strength: string;
  improvement: string;
}
interface AssignmentSpec {
  course: string;
  title: string;
  instructions: string;
  dueDays: number;
  status: 'published' | 'draft';
  released: boolean;
  submitShare: number;
  reviewed: boolean;
  gradedShare: number;
  code: boolean;
  criteria: CriterionSpec[];
  overview?: { summary: string; commonIssues: string[]; strengths: string[] };
  patterns?: { approaches: [string, number][]; commonStrengths: string[]; commonGaps: string[] };
  body: (p: Person) => Record<string, string>;
}

const FEATURES: [string, string[]][] = [
  ['attendance check-in', ['students mark attendance from their phone', 'check-in only works inside the classroom radius', 'the lecturer opens and closes attendance']],
  ['questions feed', ['students post questions during the lecture', 'classmates can upvote a question', 'questions can be anonymous to other students']],
  ['live polls', ['the lecturer opens a poll in class', 'results update live on the projector', 'polls support yes/no and multiple choice']],
  ['lesson summaries', ['a summary is generated from the lecture recording', 'the lecturer edits the summary before publishing', 'students read summaries of missed lessons']],
  ['homework review', ['students upload a PDF or a ZIP', 'feedback is given for every grading criterion', 'drafts can be checked before the deadline']],
  ['course schedule', ['weekly lessons and one-off events', 'students see upcoming lessons of all their courses', 'cancelled lessons are marked clearly']],
  ['push notifications', ['students are notified when attendance opens', 'a notification is sent when grades are released', 'notifications can be turned off per device']],
  ['grade export', ['attendance and grades are exported to Excel', 'one sheet per session', 'the export includes poll results']],
  ['course roster', ['the lecturer uploads the student list as a spreadsheet', 'students see a course when their email is on its list', 'single students can be added or removed']],
  ['lecturer dashboard', ['shows attendance per session', 'lists students with low attendance', 'shows unanswered questions']],
];
const SHALL = ['The system shall', 'The app must', 'It should be possible to', 'Users can', 'The platform will'];
const NFR_LINES = [
  ['Check-in responds quickly, even with a full lecture hall.', 'A check-in is confirmed right after the tap.', 'Pages load fast on a mobile connection.'],
  ['Passwords are stored only as salted hashes.', 'Passwords are never saved in plain text.', 'Login uses hashed passwords and expiring tokens.'],
  ['The interface supports Hebrew and right-to-left layout.', 'All screens work in Hebrew, right to left.', 'Text direction follows the Hebrew UI.'],
  ['Anonymous posts never reveal the author to other students.', 'Only the lecturer can see who wrote an anonymous question.', 'Anonymity is kept towards classmates.'],
  ['The app works on current iOS and Android browsers.', 'Students can install the app on the home screen.', 'Supported on Safari and Chrome on phones.'],
  ['All traffic is served over HTTPS.', 'Communication with the server is encrypted.', 'Location is only requested over a secure connection.'],
  ['Background jobs survive a server restart.', 'A summary that was interrupted continues after a restart.', 'Long tasks do not block the rest of the app.'],
  ['Students of one course never see data of another course.', 'Access is limited by role and course.', 'A lecturer sees only the courses they teach.'],
];
const OPENERS = ['This document lists the requirements for Class Companion.', 'Below are the requirements I identified for the system.', 'The following requirements describe the classroom app.', 'Scope: attendance, participation and homework for one course.', 'I focused on the lecturer and the student as the main users.'];

function seDoc(p: Person, featureCount: number, withUseCases: boolean): Record<string, string> {
  const feats = sample(FEATURES, featureCount);
  const prio = rand() < 0.6;
  const lines = [
    `Requirements and Use Cases - ${p.firstName} ${p.lastName} (${p.email})`,
    pick(OPENERS),
    rand() < 0.5 ? `Prepared for the Software Engineering course, week ${int(3, 5)}.` : `Version ${int(1, 3)}.${int(0, 9)}`,
    pick(['1. Functional requirements', 'Functional requirements', 'Part A - what the system does']),
    ...feats.flatMap(([name, details], i) =>
      sample(details, int(1, 3)).map((d, k) => `${pick(['FR', 'R', 'F'])}-${i + 1}.${k + 1}: ${pick(SHALL)} ${d} (${name})${prio ? `, priority ${pick(['Must', 'Should', 'Could'])}` : ''}.`),
    ),
    pick(['2. Non-functional requirements', 'Non-functional requirements', 'Part B - quality requirements']),
    ...sample(NFR_LINES, int(2, 6)).map((variants, i) => `NFR-${i + 1}: ${pick(variants)}`),
    pick(['3. Use cases', 'Use cases', 'Part C - use cases']),
    ...(withUseCases
      ? feats.slice(0, int(3, 6)).flatMap(([name, details], i) => [
          `UC-${i + 1} ${pick(['Use', 'Work with', 'Open'])} ${name}. Actor: ${pick(['Student', 'Lecturer', 'Student (primary), Lecturer'])}. ${pick(['Precondition: logged in.', 'Precondition: enrolled in the course.', 'Trigger: the lesson starts.'])}`,
          `Main flow: ${pick(details)}; then ${pick(['the system saves the result', 'a confirmation is shown', 'the class is notified', 'the list refreshes'])}.`,
          rand() < 0.7 ? `Alternative: if ${pick(['the network is down', 'the input is invalid', 'attendance is closed', 'the file is too large', 'location is not precise'])}, ${pick(['an error explains what to do', 'the draft is kept', 'the user is asked to retry', 'the action is blocked'])}.` : '',
        ])
      : [pick(['Use cases are described briefly inside the requirements.', '(use cases not finished)'])]),
  ].filter(Boolean);
  return { [`requirements-${p.n}.pdf`]: lines.join('\n') };
}

const SE1_CRITERIA: CriterionSpec[] = [
  {
    id: 'fr',
    title: 'דרישות פונקציונליות',
    description: 'רשימה ממוספרת, ברורה וניתנת לבדיקה',
    points: 30,
    feedback: {
      yes: ['הדרישות ממוספרות, מנוסחות בבירור וכל אחת מהן ניתנת לבדיקה.', 'רשימת דרישות מלאה ומסודרת לפי תחומים, עם עדיפות לכל דרישה.'],
      partial: ['רוב הדרישות ברורות, אבל חלקן כלליות מדי ("המערכת תהיה נוחה").', 'הדרישות קיימות אבל לא ממוספרות, ולכן קשה לקשר אותן לתרחישים.'],
      no: ['חסרה רשימת דרישות פונקציונליות מסודרת; הדרישות מפוזרות בתוך הטקסט.'],
    },
    suggestion: { yes: 'אפשר להוסיף לכל דרישה הפניה לתרחיש שמממש אותה.', partial: 'נסחו כל דרישה כך שאפשר לבדוק אותה, ותנו לכל אחת מזהה.', no: 'בנו טבלה: מזהה, דרישה, עדיפות.' },
    strength: 'רשימת דרישות פונקציונליות ברורה וממוספרת',
    improvement: 'לנסח דרישות כלליות כך שאפשר יהיה לבדוק אותן',
  },
  {
    id: 'nfr',
    title: 'דרישות לא פונקציונליות',
    description: 'ביצועים, אבטחה, פרטיות, נגישות',
    points: 20,
    feedback: {
      yes: ['הדרישות הלא פונקציונליות מכסות אבטחה, פרטיות וזמינות, ומנוסחות היטב.'],
      partial: ['יש דרישות לא פונקציונליות, אבל חסרות דרישות פרטיות ואבטחה.', 'הדרישות הלא פונקציונליות מעורבבות עם הפונקציונליות.'],
      no: ['כמעט אין דרישות לא פונקציונליות במסמך.'],
    },
    suggestion: { yes: 'אפשר לציין איך תיבדק כל דרישה.', partial: 'הוסיפו דרישות פרטיות (אנונימיות) ואבטחה (סיסמאות, HTTPS).', no: 'הוסיפו פרק נפרד לדרישות לא פונקציונליות.' },
    strength: 'כיסוי טוב של אבטחה ופרטיות',
    improvement: 'להוסיף דרישות לא פונקציונליות של אבטחה ופרטיות',
  },
  {
    id: 'uc',
    title: 'תרחישי שימוש מלאים',
    description: 'זרימה ראשית וזרימות חלופיות לכל תרחיש',
    points: 35,
    feedback: {
      yes: ['תרחישי השימוש מלאים: תנאי קדם, זרימה ראשית ממוספרת וזרימות חלופיות.', 'חמישה תרחישים ומעלה, לכל אחד זרימות חלופיות הגיוניות.'],
      partial: ['התרחישים כוללים זרימה ראשית, אבל לחלקם חסרות זרימות חלופיות.', 'יש פחות מחמישה תרחישים מרכזיים.'],
      no: ['התרחישים מתוארים בפסקה אחת, בלי זרימה ממוספרת ובלי זרימות חלופיות.'],
    },
    suggestion: { yes: 'אפשר להוסיף דיאגרמת תרחישים שמרכזת את כולם.', partial: 'הוסיפו לכל צעד שעלול להיכשל זרימה חלופית.', no: 'כתבו לכל תרחיש: שחקן, תנאי קדם, זרימה ראשית וזרימה חלופית.' },
    strength: 'תרחישי שימוש מפורטים עם זרימות חלופיות',
    improvement: 'להוסיף זרימות חלופיות לצעדים שעלולים להיכשל',
  },
  {
    id: 'style',
    title: 'סדר והצגה',
    description: 'מבנה ברור, כותרות, טבלאות',
    points: 15,
    feedback: {
      yes: ['המסמך מסודר וקל לקריאה, עם כותרות וטבלאות.'],
      partial: ['המבנה סביר, אבל חסר תוכן עניינים וחלק מהטבלאות לא אחידות.'],
      no: ['המסמך קשה למעקב: אין כותרות ואין חלוקה לפרקים.'],
    },
    suggestion: { yes: 'מצוין, שמרו על המבנה הזה בתרגילים הבאים.', partial: 'הוסיפו תוכן עניינים ואחדו את פורמט הטבלאות.', no: 'חלקו את המסמך לפרקים לפי תבנית ה-SRS.' },
    strength: 'מסמך מסודר וקריא',
    improvement: 'לשפר את מבנה המסמך',
  },
];

const SE2_CRITERIA: CriterionSpec[] = [
  {
    id: 'class',
    title: 'דיאגרמת מחלקות',
    description: 'מחלקות, שדות, קשרים וריבוי',
    points: 40,
    feedback: {
      yes: ['דיאגרמת המחלקות מלאה: שדות, פעולות, סוגי קשרים וריבוי נכונים.'],
      partial: ['המחלקות נכונות, אבל חסר ריבוי בחלק מהקשרים.', 'יש בלבול בין aggregation ל-composition בשני קשרים.'],
      no: ['דיאגרמת המחלקות חלקית מאוד ואינה מתארת את הקשרים.'],
    },
    suggestion: { yes: 'אפשר להוסיף הערות על אילוצים חשובים.', partial: 'בדקו בכל קשר אם החלק יכול להתקיים בלי השלם, וסמנו ריבוי בשני הצדדים.', no: 'התחילו מהישויות בתרחישים והוסיפו את הקשרים ביניהן.' },
    strength: 'דיאגרמת מחלקות מדויקת',
    improvement: 'להשלים ריבוי ולתקן סוגי קשרים',
  },
  {
    id: 'seq',
    title: 'דיאגרמות רצף',
    description: 'לפחות שלוש, כולל זרימה חלופית',
    points: 40,
    feedback: {
      yes: ['שלוש דיאגרמות רצף ברורות, כולל בלוק alt לזרימה החלופית.'],
      partial: ['יש דיאגרמות רצף, אבל אין בהן התייחסות לזרימה חלופית.', 'הודעות החזרה מסומנות בחץ מלא במקום מקווקו.'],
      no: ['יש דיאגרמת רצף אחת בלבד, בלי סדר הודעות ברור.'],
    },
    suggestion: { yes: 'אפשר להוסיף דיאגרמה לתרחיש שגיאה.', partial: 'הוסיפו בלוק alt לזרימה החלופית וסמנו הודעות חזרה בחץ מקווקו.', no: 'בחרו שלושה תרחישים ושרטטו לכל אחד את סדר ההודעות.' },
    strength: 'דיאגרמות רצף שמתארות גם זרימות חלופיות',
    improvement: 'להוסיף זרימות חלופיות לדיאגרמות הרצף',
  },
  {
    id: 'consistency',
    title: 'עקביות בין הדיאגרמות',
    description: 'אותם שמות ופעולות בשתי הדיאגרמות',
    points: 20,
    feedback: {
      yes: ['כל הודעה בדיאגרמות הרצף מתאימה לפעולה בדיאגרמת המחלקות.'],
      partial: ['רוב הפעולות תואמות, אבל יש הודעות בדיאגרמת הרצף שאין להן פעולה במחלקה.'],
      no: ['שמות המחלקות שונים בין הדיאגרמות.'],
    },
    suggestion: { yes: 'מצוין.', partial: 'הוסיפו למחלקות את הפעולות שמופיעות בדיאגרמות הרצף.', no: 'אחדו את שמות המחלקות והפעולות בשתי הדיאגרמות.' },
    strength: 'עקביות מלאה בין הדיאגרמות',
    improvement: 'להתאים בין ההודעות בדיאגרמות הרצף לפעולות במחלקות',
  },
];

const DS1_CRITERIA: CriterionSpec[] = [
  {
    id: 'correct',
    title: 'נכונות המימוש',
    description: 'הכנסה, מחיקה, חיפוש והיפוך',
    points: 50,
    feedback: {
      yes: ['כל הפעולות ממומשות נכון, כולל מקרי קצה של רשימה ריקה ואיבר יחיד.'],
      partial: ['המימוש עובד ברוב המקרים, אבל מחיקת האיבר האחרון לא מעדכנת את tail.', 'היפוך הרשימה מאבד את האיבר הראשון כשהרשימה באורך 1.'],
      no: ['פעולת המחיקה לא מטפלת במקרים בסיסיים וגורמת ל-NullPointerException.'],
    },
    suggestion: { yes: 'אפשר להוסיף iterator למחלקה.', partial: 'בדקו את מקרי הקצה: רשימה ריקה, איבר יחיד ומחיקת האיבר האחרון.', no: 'כתבו קודם בדיקות למקרי הקצה ואז תקנו את המחיקה.' },
    strength: 'מימוש נכון שמטפל במקרי קצה',
    improvement: 'לטפל במקרי קצה במחיקה ובהיפוך',
  },
  {
    id: 'complexity',
    title: 'ניתוח סיבוכיות',
    description: 'לכל פעולה, עם הסבר',
    points: 25,
    feedback: {
      yes: ['ניתוח הסיבוכיות נכון לכל הפעולות ומוסבר היטב.'],
      partial: ['הסיבוכיות מצוינת, אבל בלי הסבר, והמחיקה לפי ערך סומנה O(1).'],
      no: ['חסר ניתוח סיבוכיות.'],
    },
    suggestion: { yes: 'מצוין.', partial: 'הסבירו בכל פעולה כמה צמתים עוברים במקרה הגרוע.', no: 'הוסיפו לכל פעולה את הסיבוכיות במקרה הגרוע ונימוק קצר.' },
    strength: 'ניתוח סיבוכיות מלא ומנומק',
    improvement: 'לנמק את ניתוח הסיבוכיות',
  },
  {
    id: 'tests',
    title: 'בדיקות',
    description: 'בדיקות יחידה למקרי קצה',
    points: 15,
    feedback: {
      yes: ['בדיקות יחידה מסודרות שמכסות גם מקרי קצה.'],
      partial: ['יש בדיקות, אבל רק למקרה הרגיל.'],
      no: ['אין בדיקות בהגשה.'],
    },
    suggestion: { yes: 'אפשר להוסיף בדיקה לרשימה גדולה.', partial: 'הוסיפו בדיקות לרשימה ריקה ולמחיקת האיבר האחרון.', no: 'הוסיפו קובץ בדיקות עם JUnit.' },
    strength: 'בדיקות יחידה טובות',
    improvement: 'להוסיף בדיקות למקרי קצה',
  },
  {
    id: 'style',
    title: 'סגנון קוד',
    description: 'שמות, הערות, מבנה',
    points: 10,
    feedback: { yes: ['הקוד קריא, עם שמות ברורים והערות במקומות הנכונים.'], partial: ['הקוד קריא ברובו, אבל יש שמות משתנים כמו a ו-tmp2.'], no: ['הקוד קשה לקריאה ואין בו הערות.'] },
    suggestion: { yes: 'מצוין.', partial: 'תנו למשתנים שמות שמתארים את התפקיד שלהם.', no: 'חלקו את הקוד לפעולות קטנות והוסיפו הערות.' },
    strength: 'קוד קריא ומסודר',
    improvement: 'לשפר שמות משתנים',
  },
];

function javaList(p: Person): Record<string, string> {
  const N = pick(['Node', 'ListNode', 'Link', 'Cell', 'Item']);
  const V = pick(['value', 'data', 'item', 'val', 'elem']);
  const X = pick(['next', 'link', 'succ']);
  const H = pick(['head', 'first', 'start', 'front']);
  const C = pick(['cur', 'current', 'walker', 'p', 'it', 'node']);
  const S = pick(['size', 'count', 'length', 'n']);
  const cls = pick(['LinkedList', 'MyLinkedList', 'SinglyLinkedList', 'GenericList']);
  const withTail = rand() < 0.6;
  const T = pick(['tail', 'last', 'end']);
  const doc = (text: string) => (rand() < 0.6 ? `    /** ${text} */\n` : rand() < 0.5 ? `    // ${text}\n` : '');

  const add = withTail
    ? `${doc(pick(['Adds a value at the end in constant time.', 'Append, O(1) thanks to the tail pointer.', 'Insert at the back.']))}    public void add(E x) {
        ${N}<E> fresh = new ${N}<>(x);
        if (${H} == null) { ${H} = ${T} = fresh; }
        else { ${T}.${X} = fresh; ${T} = fresh; }
        ${S}++;
    }`
    : `${doc(pick(['Walks to the end and appends.', 'Append, O(n).', 'Adds x as the last element.']))}    public void add(E x) {
        if (${H} == null) { ${H} = new ${N}<>(x); ${S}++; return; }
        ${N}<E> ${C} = ${H};
        ${pick([`while (${C}.${X} != null) ${C} = ${C}.${X};`, `for (; ${C}.${X} != null; ${C} = ${C}.${X}) { }`])}
        ${C}.${X} = new ${N}<>(x);
        ${S}++;
    }`;

  const remove = pick([
    `${doc('Removes the first node holding x.')}    public boolean remove(E x) {
        ${N}<E> prev = null, ${C} = ${H};
        while (${C} != null && !${C}.${V}.equals(x)) { prev = ${C}; ${C} = ${C}.${X}; }
        if (${C} == null) return false;
        if (prev == null) ${H} = ${C}.${X}; else prev.${X} = ${C}.${X};${withTail ? `\n        if (${C} == ${T}) ${T} = prev;` : ''}
        ${S}--;
        return true;
    }`,
    `${doc(pick(['Delete by value, O(n).', 'Returns true when something was removed.']))}    public boolean remove(E x) {
        if (${H} == null) return false;
        if (${H}.${V}.equals(x)) { ${H} = ${H}.${X}; ${S}--; return true; }
        for (${N}<E> ${C} = ${H}; ${C}.${X} != null; ${C} = ${C}.${X}) {
            if (${C}.${X}.${V}.equals(x)) {
                ${C}.${X} = ${C}.${X}.${X};
                ${S}--;
                return true;
            }
        }
        return false;
    }`,
  ]);

  const reverse = pick([
    `${doc('Reverses the list in place.')}    public void reverse() {
        ${N}<E> prev = null, ${C} = ${H};${withTail ? `\n        ${T} = ${H};` : ''}
        while (${C} != null) {
            ${N}<E> following = ${C}.${X};
            ${C}.${X} = prev;
            prev = ${C};
            ${C} = following;
        }
        ${H} = prev;
    }`,
    `${doc(pick(['Recursive reverse.', 'Reverse using recursion, O(n) time and stack.']))}    public void reverse() {${withTail ? `\n        ${T} = ${H};` : ''}
        ${H} = reverseFrom(${H});
    }

    private ${N}<E> reverseFrom(${N}<E> ${C}) {
        if (${C} == null || ${C}.${X} == null) return ${C};
        ${N}<E> rest = reverseFrom(${C}.${X});
        ${C}.${X}.${X} = ${C};
        ${C}.${X} = null;
        return rest;
    }`,
  ]);

  const extras = sample(
    [
      `    public boolean contains(E x) {\n        for (${N}<E> ${C} = ${H}; ${C} != null; ${C} = ${C}.${X}) if (${C}.${V}.equals(x)) return true;\n        return false;\n    }`,
      `    public E get(int index) {\n        if (index < 0 || index >= ${S}) throw new IndexOutOfBoundsException(index);\n        ${N}<E> ${C} = ${H};\n        for (int i = 0; i < index; i++) ${C} = ${C}.${X};\n        return ${C}.${V};\n    }`,
      `    public void addFirst(E x) {\n        ${N}<E> fresh = new ${N}<>(x);\n        fresh.${X} = ${H};\n        ${H} = fresh;${withTail ? `\n        if (${T} == null) ${T} = fresh;` : ''}\n        ${S}++;\n    }`,
      `    @Override\n    public String toString() {\n        StringBuilder sb = new StringBuilder("[");\n        for (${N}<E> ${C} = ${H}; ${C} != null; ${C} = ${C}.${X}) sb.append(${C}.${V}).append(${C}.${X} == null ? "" : ", ");\n        return sb.append("]").toString();\n    }`,
      `    public boolean isEmpty() { return ${S} == 0; }`,
      `    public void clear() { ${H} = null;${withTail ? ` ${T} = null;` : ''} ${S} = 0; }`,
    ],
    int(1, 4),
  );

  const methods = shuffle([add, remove, reverse, ...extras]).join('\n\n');
  const list = `${rand() < 0.5 ? `// ${p.firstName} ${p.lastName}, Data Structures exercise 1\n` : ''}public class ${cls}<E> {
    private static class ${N}<E> {
        E ${V};
        ${N}<E> ${X};
        ${N}(E ${V}) { this.${V} = ${V}; }
    }

    private ${N}<E> ${H};${withTail ? `\n    private ${N}<E> ${T};` : ''}
    private int ${S};

${methods}

    public int ${S === 'n' ? 'size' : S}() { return ${S}; }
}
`;
  const readme = [
    `# ${pick(['Exercise 1', 'Linked list', 'HW1 - linked list'])} (${p.firstName} ${p.lastName})`,
    '',
    pick([
      `I implemented a singly linked list${withTail ? ' that keeps a pointer to the last node' : ''}.`,
      `A generic singly linked list${withTail ? ' with head and tail pointers' : ' with a head pointer only'}.`,
      `The list is built from ${N} objects that point to the following one.`,
    ]),
    '',
    pick(['## Complexity', 'Running times:', '## Analysis', 'Time complexity of each operation:']),
    ...shuffle([
      pick([`- add: O(${withTail ? '1' : 'n'})`, `Appending costs O(${withTail ? '1' : 'n'})${withTail ? ', the tail pointer avoids a full walk' : ' because I walk from the head'}.`, `| add | O(${withTail ? '1' : 'n'}) |`]),
      pick(['- remove: O(n)', 'Removing by value is linear, the value may be the last node or not there at all.', '| remove | O(n) |', 'remove scans until it finds the value, so O(n) in the worst case.']),
      pick(['- reverse: O(n)', 'Reversing touches each node exactly once (linear time).', '| reverse | O(n) |', `reverse is O(n) time${rand() < 0.5 ? ' and O(1) extra memory' : ''}.`]),
    ]),
    ...sample(
      [
        'Edge cases I checked: the empty list and a list with one element.',
        'Run the tests with ./gradlew test.',
        'Tests use JUnit 5.',
        `It took me about ${int(2, 6)} hours.`,
        'The hardest part was updating the pointers when removing.',
        `I added ${extras.length} helper method${extras.length === 1 ? '' : 's'} beyond what was required.`,
        'I first drew the pointers on paper before writing reverse.',
        `Tested with lists of up to ${int(5, 50)} elements.`,
      ],
      int(1, 3),
    ),
  ].join('\n');
  const files: Record<string, string> = { [`src/${cls}.java`]: list, 'README.md': readme };
  if (rand() < 0.75) {
    const t = pick(['list', 'l', 'xs', 'sut']);
    const cases = sample(
      [
        `    @Test void addsAndCounts() {\n        ${cls}<Integer> ${t} = new ${cls}<>();\n        ${t}.add(${int(1, 9)}); ${t}.add(${int(10, 50)});\n        assertEquals(2, ${t}.size());\n    }`,
        `    @Test void removeFromEmptyList() {\n        assertFalse(new ${cls}<String>().remove("${pick(['x', 'a', 'missing'])}"));\n    }`,
        `    @Test void removeLastElement() {\n        ${cls}<Integer> ${t} = new ${cls}<>();\n        ${t}.add(${int(1, 5)}); ${t}.add(${int(6, 9)});\n        assertTrue(${t}.remove(${int(6, 9)}) || ${t}.size() == 2);\n    }`,
        `    @Test void reverseSingle() {\n        ${cls}<String> ${t} = new ${cls}<>();\n        ${t}.add("${pick(['a', 'only', 'one'])}");\n        ${t}.reverse();\n        assertEquals(1, ${t}.size());\n    }`,
        `    @Test void reverseKeepsSize() {\n        ${cls}<Integer> ${t} = new ${cls}<>();\n        for (int i = 0; i < ${int(3, 8)}; i++) ${t}.add(i);\n        int before = ${t}.size();\n        ${t}.reverse();\n        assertEquals(before, ${t}.size());\n    }`,
      ],
      int(1, 4),
    );
    files[`test/${cls}Test.java`] = `import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\n\nclass ${cls}Test {\n${cases.join('\n\n')}\n}\n`;
  }
  return files;
}

const ASSIGNMENTS: AssignmentSpec[] = [
  {
    course: 'se',
    title: 'תרגיל 1: דרישות ותרחישי שימוש',
    instructions: 'כתבו מסמך דרישות למערכת "Class Companion": דרישות פונקציונליות ממוספרות, דרישות לא פונקציונליות, ולפחות חמישה תרחישי שימוש עם זרימה ראשית וזרימות חלופיות. הגישו PDF.',
    dueDays: -12,
    status: 'published',
    released: true,
    submitShare: 0.92,
    reviewed: true,
    gradedShare: 1,
    code: false,
    criteria: SE1_CRITERIA,
    overview: {
      summary: 'רוב הכיתה כתבה דרישות פונקציונליות טובות. החולשה הנפוצה היא בתרחישי השימוש: לחלק ניכר חסרות זרימות חלופיות, ובחלק מההגשות הדרישות הלא פונקציונליות כלליות מדי.',
      commonIssues: ['חסרות זרימות חלופיות בתרחישי השימוש', 'דרישות לא פונקציונליות בלי פרטיות ואבטחה', 'דרישות שלא ניתן לבדוק ("המערכת תהיה מהירה")'],
      strengths: ['רשימות דרישות ממוספרות וברורות', 'מסמכים מסודרים עם טבלאות'],
    },
    patterns: {
      approaches: [['טבלת דרישות ממוספרות עם עדיפויות', 14], ['רשימת דרישות לפי מסכים באפליקציה', 9], ['סיפורי משתמש לצד תרחישי שימוש', 7]],
      commonStrengths: ['רשימת דרישות פונקציונליות ברורה', 'מסמך מסודר'],
      commonGaps: ['זרימות חלופיות', 'דרישות פרטיות'],
    },
    body: (p) => seDoc(p, int(4, 8), rand() < 0.85),
  },
  {
    course: 'se',
    title: 'תרגיל 2: דיאגרמות מחלקה ורצף',
    instructions: 'שרטטו דיאגרמת מחלקות של המערכת, ולפחות שלוש דיאגרמות רצף לתרחישים מתרגיל 1, כולל זרימה חלופית אחת. ודאו שההודעות בדיאגרמות הרצף מתאימות לפעולות במחלקות. הגישו PDF.',
    dueDays: 4,
    status: 'published',
    released: false,
    submitShare: 0.4,
    reviewed: true,
    gradedShare: 0,
    code: false,
    criteria: SE2_CRITERIA,
    body: (p) => ({
      [`diagrams-${p.n}.pdf`]: [
        `Class and sequence diagrams - ${p.firstName} ${p.lastName}`,
        `Classes: ${sample(['User', 'Course', 'Session', 'Attendance', 'Post', 'Poll', 'Assignment', 'Submission', 'Review'], int(5, 9)).join(', ')}.`,
        `Sequence diagrams: ${sample(['check-in', 'start attendance', 'answer a poll', 'submit homework', 'post a question'], 3).join(', ')}.`,
        rand() < 0.6 ? 'Includes an alt block for the out-of-range flow.' : 'Main flows only.',
      ].join('\n'),
    }),
  },
  {
    course: 'se',
    title: 'תרגיל 3: תוכנית בדיקות',
    instructions: 'כתבו תוכנית בדיקות לשלושה רכיבים מרכזיים: מה נבדק, איך, ומה התוצאה הצפויה.',
    dueDays: 18,
    status: 'draft',
    released: false,
    submitShare: 0,
    reviewed: false,
    gradedShare: 0,
    code: false,
    criteria: [
      { ...SE2_CRITERIA[0], id: 'scope', title: 'היקף הבדיקות', description: 'כיסוי הרכיבים המרכזיים', points: 50 },
      { ...SE2_CRITERIA[2], id: 'cases', title: 'מקרי בדיקה', description: 'קלט, צעדים ותוצאה צפויה', points: 50 },
    ],
    body: () => ({}),
  },
  {
    course: 'ds',
    title: 'תרגיל 1: רשימה מקושרת',
    instructions: 'ממשו רשימה מקושרת גנרית ב-Java עם הכנסה, מחיקה והיפוך במקום. צרפו ניתוח סיבוכיות ובדיקות יחידה. הגישו ZIP של הפרויקט.',
    dueDays: -5,
    status: 'published',
    released: false,
    submitShare: 0.87,
    reviewed: true,
    gradedShare: 0.55,
    code: true,
    criteria: DS1_CRITERIA,
    overview: {
      summary: 'רוב המימושים נכונים במקרה הרגיל. הבעיה הנפוצה היא מקרי קצה: מחיקת האיבר האחרון והיפוך של רשימה באורך 1. רבים לא נימקו את ניתוח הסיבוכיות.',
      commonIssues: ['מחיקת האיבר האחרון לא מעדכנת את tail', 'אין בדיקות למקרי קצה', 'ניתוח סיבוכיות בלי נימוק'],
      strengths: ['קוד קריא', 'שימוש נכון בגנריות'],
    },
    body: (p) => javaList(p),
  },
];

const today = (d: number) => addDays(TODAY, d);
for (const spec of ASSIGNMENTS) {
  const course = COURSES.find((c) => c.key === spec.course)!;
  const dueAt = at(today(spec.dueDays), '23:59');
  const createdAt = at(today(Math.min(spec.dueDays - 10, -1)), '09:00');
  const maxPoints = spec.criteria.reduce((n, c) => n + c.points, 0);
  const assignment = await put(
    Assignment,
    {
      courseId: courseIds[spec.course],
      title: spec.title,
      instructions: spec.instructions,
      dueAt,
      maxPoints,
      criteria: spec.criteria.map(({ id, title, description, points }) => ({ id, title, description, points })),
      practiceLimit: 3,
      status: spec.status,
      gradesReleased: spec.released,
    },
    createdAt,
  );
  if (spec.status === 'draft') continue;

  const pool = signedUp(course.roster);
  let submitters = sample(pool, Math.round(pool.length * spec.submitShare));
  // Dana (student 1) is the student-side screenshot account: she submitted the first assignment and has a reviewed draft of the second.
  if (spec.title.startsWith('תרגיל 1') && spec.course === 'se' && !submitters.includes(1)) submitters = [1, ...submitters.slice(1)];
  if (spec.title.startsWith('תרגיל 2')) submitters = submitters.filter((n) => n !== 1);
  const graded = new Set(sample(submitters, Math.round(submitters.length * spec.gradedShare)));
  const reviewedSubs: { approach: string; strengths: string[]; improvements: string[] }[] = [];
  const copyPair = spec.title.startsWith('תרגיל 1') && spec.course === 'se' ? sample(submitters.filter((n) => n !== 1), 2) : [];
  let copied: Record<string, string> | null = null;

  for (const n of submitters) {
    const p = person(n);
    const late = !spec.code && spec.dueDays < 0 && rand() < 0.1 ? int(2, 30) * HOUR : 0;
    const submittedAt = spec.dueDays < 0 ? new Date(late ? dueAt.getTime() + late : dueAt.getTime() - int(1, 96) * HOUR) : new Date(NOW.getTime() - int(1, 60) * HOUR);
    let body = spec.body(p);
    if (copyPair.includes(n)) {
      if (copied) body = Object.fromEntries(Object.entries(copied).map(([k, v]) => [k.replace(/\d+/, String(n)), v.replace(/^.*\n/, `Requirements and Use Cases - ${p.firstName} ${p.lastName} (${p.email})\n`)]));
      else copied = body;
    }
    const danaA1 = n === 1 && spec.course === 'se' && spec.title.startsWith('תרגיל 1');
    const verdicts: Met[] = danaA1
      ? (['yes', 'yes', 'yes', 'partial'] as Met[])
      : spec.criteria.map((c) => {
          const r = rand() * 0.55 + p.skill * 0.6 + (EASE[c.id] ?? 0);
          return r > 0.72 ? 'yes' : r > 0.45 ? 'partial' : 'no';
        });
    const reviewCriteria = spec.criteria.map((c, k) => ({
      criterionId: c.id,
      met: verdicts[k],
      feedback: pick(c.feedback[verdicts[k]]),
      suggestion: c.suggestion[verdicts[k]],
      points: round1(c.points * POINTS_FOR[verdicts[k]]),
    }));
    const suggested = reviewCriteria.reduce((s, c) => s + c.points, 0);
    const strengths = spec.criteria.filter((_, k) => verdicts[k] === 'yes').map((c) => c.strength).slice(0, 3);
    const improvements = spec.criteria.filter((_, k) => verdicts[k] !== 'yes').map((c) => c.improvement).slice(0, 3);
    const share = suggested / maxPoints;
    const approach = spec.code
      ? pick(['רשימה חד-כיוונית עם מצביע לזנב', 'רשימה חד-כיוונית בלי זנב, הכנסה בסוף במעבר', 'רשימה עם צומת דמה בראש'])
      : spec.patterns
        ? pick(spec.patterns.approaches)[0]
        : pick(['דיאגרמת מחלקות לפי הישויות בתרחישים', 'דיאגרמות רצף לפי שלושת התרחישים המרכזיים']);
    const review = spec.reviewed
      ? {
          status: 'done',
          error: '',
          summary:
            share > 0.85
              ? 'הגשה מצוינת: כל הקריטריונים כמעט מלאים, וההגשה מסודרת ומנומקת.'
              : share > 0.65
                ? `הגשה טובה. החוזקה העיקרית: ${strengths[0] ?? 'מבנה ברור'}. כדאי לשפר: ${improvements[0] ?? 'פרטים קטנים'}.`
                : `ההגשה עונה על חלק מהדרישות. הדבר החשוב ביותר לשפר: ${improvements[0]}.`,
          approach,
          strengths: strengths.length ? strengths : ['ההגשה עומדת בזמן ובפורמט הנדרש'],
          improvements,
          criteria: reviewCriteria,
          model: 'aya-expanse:8b',
          reviewedAt: new Date(submittedAt.getTime() + int(1, 4) * MIN),
        }
      : { status: 'queued' };
    if (spec.reviewed) reviewedSubs.push({ approach, strengths: review.strengths as string[], improvements });

    const gradePoints = spec.criteria.map((c, k) => ({ criterionId: c.id, points: Math.max(0, Math.min(c.points, Math.round(reviewCriteria[k].points + (rand() < 0.3 ? pick([-3, -2, 2, 3, 5]) : 0)))) }));
    const isGraded = graded.has(n);
    const ext = spec.code ? '.zip' : '.pdf';
    const fileName = spec.code ? `linked-list-${p.firstName === 'דנה' ? 'dana' : `s${n}`}.zip` : `${Object.keys(body)[0]}`;
    const data = spec.code ? await makeZip(body) : makePdf(Object.values(body)[0].split('\n'));
    const sub = await put(
      Submission,
      {
        assignmentId: assignment._id,
        courseId: courseIds[spec.course],
        email: p.email,
        studentId: users.get(n),
        kind: 'final',
        fileName,
        fileSize: data.length,
        files: Object.entries(body).map(([k, text]) => ({ path: k, text, code: k.endsWith('.java') })),
        submittedAt,
        lateMs: late,
        review,
        ...(isGraded
          ? {
              grade: {
                points: gradePoints.reduce((s, g) => s + g.points, 0),
                criteria: gradePoints,
                comment: danaA1 ? 'עבודה טובה מאוד. תרחישי השימוש מפורטים ומלאים; בתרגיל הבא כדאי לאחד את עיצוב הטבלאות.' : rand() < 0.5 ? pick(['עבודה טובה, המשיכו כך.', 'שימו לב לזרימות החלופיות בתרגיל הבא.', 'מסמך מסודר מאוד.', 'חסר עוד קצת פירוט בתרחישים.', 'כל הכבוד על הניסוח הברור.']) : '',
                gradedAt: new Date(dueAt.getTime() + int(30, 100) * HOUR),
              },
            }
          : {}),
      },
      submittedAt,
    );
    sub.storedPath = path.join(config.submissionsDir, `${sub.id}${ext}`);
    await writeFile(sub.storedPath, data);
    await sub.save({ timestamps: false });
  }

  // Practice drafts: a few students on each published assignment; Dana has one reviewed draft of assignment 2.
  const drafters = spec.title.startsWith('תרגיל 2') && spec.course === 'se' ? [1, ...sample(pool.filter((n) => n !== 1), 6)] : sample(pool, 5);
  for (const n of drafters) {
    const p = person(n);
    const verdicts: Met[] = spec.criteria.map((_, k) => (n === 1 ? (['yes', 'partial', 'partial'] as Met[])[k] ?? 'partial' : pick(['yes', 'partial', 'no'] as Met[])));
    const body = spec.body(p);
    const data = spec.code ? await makeZip(body) : makePdf(Object.values(body)[0].split('\n'));
    const when = spec.dueDays < 0 ? new Date(dueAt.getTime() - int(30, 120) * HOUR) : new Date(NOW.getTime() - int(2, 30) * HOUR);
    const draft = await put(
      Submission,
      {
        assignmentId: assignment._id,
        courseId: courseIds[spec.course],
        email: p.email,
        studentId: users.get(n),
        kind: 'practice',
        fileName: n === 1 ? 'diagrams-draft.pdf' : spec.code ? `draft-${n}.zip` : `draft-${n}.pdf`,
        fileSize: data.length,
        files: Object.entries(body).map(([k, text]) => ({ path: k, text, code: k.endsWith('.java') })),
        submittedAt: when,
        review: {
          status: 'done',
          summary: n === 1 ? 'טיוטה טובה. דיאגרמת המחלקות מלאה; בדיאגרמות הרצף חסרה זרימה חלופית, והודעות החזרה מסומנות בחץ מלא.' : 'טיוטה סבירה. כדאי להשלים את הקריטריונים החלקיים לפני ההגשה.',
          approach: '',
          strengths: spec.criteria.filter((_, k) => verdicts[k] === 'yes').map((c) => c.strength),
          improvements: spec.criteria.filter((_, k) => verdicts[k] !== 'yes').map((c) => c.improvement),
          criteria: spec.criteria.map((c, k) => ({ criterionId: c.id, met: verdicts[k], feedback: pick(c.feedback[verdicts[k]]), suggestion: c.suggestion[verdicts[k]], points: round1(c.points * POINTS_FOR[verdicts[k]]) })),
          model: 'aya-expanse:8b',
          reviewedAt: new Date(when.getTime() + 2 * MIN),
        },
      },
      when,
    );
    draft.storedPath = path.join(config.submissionsDir, `${draft.id}${spec.code ? '.zip' : '.pdf'}`);
    await writeFile(draft.storedPath, data);
    await draft.save({ timestamps: false });
  }

  if (spec.overview) assignment.set({ classOverview: { ...spec.overview, generatedAt: new Date(dueAt.getTime() + 26 * HOUR), basedOn: reviewedSubs.length } });
  if (spec.patterns) {
    const total = spec.patterns.approaches.reduce((s, [, c]) => s + c, 0);
    assignment.set({
      classPatterns: {
        approaches: spec.patterns.approaches.map(([description, c]) => ({ description, count: Math.round((c / total) * reviewedSubs.length) })),
        commonStrengths: spec.patterns.commonStrengths,
        commonGaps: spec.patterns.commonGaps,
        basedOn: reviewedSubs.length,
        generatedAt: new Date(dueAt.getTime() + 30 * HOUR),
      },
    });
  }
  await assignment.save({ timestamps: false });
}

// Dana's comparison with the class on assignment 1 (built from the per-criterion numbers, like the real feature).
{
  const a1 = await Assignment.findOne({ courseId: courseIds.se, title: /^תרגיל 1/ });
  const mine = a1 && (await Submission.findOne({ assignmentId: a1._id, email: person(1).email, kind: 'final' }));
  if (a1 && mine) {
    const others = await Submission.find({ assignmentId: a1._id, kind: 'final', email: { $ne: mine.email } });
    const likeMost: string[] = [];
    const othersDid: string[] = [];
    const standOut: string[] = [];
    for (const c of a1.criteria) {
      const share = Math.round((others.filter((o) => o.review?.criteria.find((x) => x.criterionId === c.id)?.met === 'yes').length / others.length) * 100);
      const met = mine.review?.criteria.find((x) => x.criterionId === c.id)?.met;
      if (met === 'yes' && share >= 50) likeMost.push(`${c.title}: עמדת בדרישה, כמו ${share}% מהכיתה`);
      else if (met === 'yes') standOut.push(`${c.title}: עמדת בדרישה, ורק ${share}% מהכיתה עמדו בה`);
      else if (share >= 50) othersDid.push(`${c.title}: ${share}% מהכיתה עמדו בדרישה, ואצלך ${met === 'partial' ? 'זה חלקי' : 'זה חסר'}`);
    }
    mine.set({
      comparison: {
        status: 'done',
        error: '',
        summary: 'הגישה שלך, טבלת דרישות ממוספרת עם עדיפויות, היא הנפוצה בכיתה. ברוב הקריטריונים את ברמה של הכיתה, ובתרחישי השימוש ההגשה שלך מפורטת יותר מהממוצע.',
        likeMost,
        othersDid,
        standOut,
        classSize: others.length,
        generatedAt: new Date(a1.dueAt.getTime() + 3 * 24 * HOUR),
      },
    });
    await mine.save({ timestamps: false });
  }
}

// 8. Calendar events.
const nextWeekday = (wd: number, after = 1) => {
  for (let i = after; i < after + 7; i++) if (weekdayOf(today(i)) === wd) return today(i);
  return today(after);
};
await CourseEvent.insertMany([
  { courseId: courseIds.se, kind: 'exam', date: nextWeekday(2, 8), start: '12:00', end: '13:00', title: 'בוחן אמצע סמסטר', place: 'בניין 3, חדר 7', notes: 'חומר: שיעורים 1–6' },
  { courseId: courseIds.se, kind: 'office', date: nextWeekday(1), start: '15:00', end: '16:00', title: 'שעת קבלה לפני הבוחן', place: 'בניין 3, חדר 312' },
  { courseId: courseIds.ds, kind: 'cancelled', date: nextWeekday(3, 2), slotId: 'tut', title: 'התרגול מבוטל (יום ספורט)' },
  { courseId: courseIds.ds, kind: 'extra', date: nextWeekday(4), start: '12:00', end: '13:30', title: 'תרגול חזרה', place: 'בניין 26, חדר 14' },
]);

// ───────────── report ─────────────
const counts = await Promise.all([Course, Session, Attendance, Post, Poll, PollResponse, LessonSummary, Assignment, Submission, CourseEvent].map((M) => (M as mongoose.Model<any>).countDocuments()));
console.log('Showcase data ready.');
console.log(`  courses ${counts[0]}, sessions ${counts[1]}, attendance ${counts[2]}, posts ${counts[3]}, polls ${counts[4]} (${counts[5]} answers),`);
console.log(`  summaries ${counts[6]}, assignments ${counts[7]}, submissions ${counts[8]}, events ${counts[9]}`);
console.log(`  lecturer: ${LECTURER.email}   student: ${person(1).email} (${person(1).firstName} ${person(1).lastName})`);
console.log(`  new accounts use the password ${DEMO_PASSWORD}; existing accounts keep theirs`);
await mongoose.disconnect();
