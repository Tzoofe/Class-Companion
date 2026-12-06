import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { Assignment, Submission } from '../src/models/Assignment';
import { Attendance } from '../src/models/Attendance';
import { Course } from '../src/models/Course';
import { CourseEvent } from '../src/models/CourseEvent';
import { LessonSummary } from '../src/models/LessonSummary';
import { Poll, PollResponse } from '../src/models/Poll';
import { Post } from '../src/models/Post';
import { Session } from '../src/models/Session';
import { User } from '../src/models/User';
import { hashPassword } from '../src/lib/auth';
import { api, createLecturer, loginToken, useTestDb } from './helpers';

useTestDb();

/** A course with one of everything, written straight to the collections (validation isn't what's under test). */
async function fullCourse(lecturerId: Types.ObjectId, dir: string) {
  const course = await Course.create({ name: 'C', lecturerId, roster: [{ email: 'dana@uni.ac.il', firstName: 'דנה', lastName: 'כהן' }] });
  const courseId = course._id;
  const sessionId = new Types.ObjectId();
  const pollId = new Types.ObjectId();
  const assignmentId = new Types.ObjectId();
  const subFile = path.join(dir, 'sub.pdf');
  const mediaFile = path.join(dir, 'lesson.m4a');
  writeFileSync(subFile, 'x');
  writeFileSync(mediaFile, 'x');
  await Promise.all([
    Session.collection.insertOne({ _id: sessionId, courseId }),
    Attendance.collection.insertOne({ sessionId, email: 'dana@uni.ac.il' }),
    Post.collection.insertOne({ courseId, authorId: new Types.ObjectId(), clientId: String(courseId) }),
    Poll.collection.insertOne({ _id: pollId, courseId }),
    PollResponse.collection.insertOne({ pollId, email: 'dana@uni.ac.il' }),
    LessonSummary.collection.insertOne({ courseId, mediaPath: mediaFile }),
    Assignment.collection.insertOne({ _id: assignmentId, courseId }),
    Submission.collection.insertOne({ assignmentId, courseId, email: 'dana@uni.ac.il', storedPath: subFile }),
    CourseEvent.collection.insertOne({ courseId }),
  ]);
  return { course, files: [subFile, mediaFile] };
}

const counts = () =>
  Promise.all([Course, Session, Attendance, Post, Poll, PollResponse, LessonSummary, Assignment, Submission, CourseEvent].map((m) => (m as typeof Course).countDocuments()));

describe('DELETE /api/courses/:id', () => {
  it('deletes the course with everything in it, including stored files, and leaves other courses alone', async () => {
    const lect = await createLecturer();
    const dir = mkdtempSync(path.join(tmpdir(), 'cc-delete-'));
    const doomed = await fullCourse(lect._id, dir);
    const kept = await fullCourse(lect._id, mkdtempSync(path.join(tmpdir(), 'cc-keep-')));
    const token = await loginToken('lect@uni.ac.il');

    const res = await api().delete(`/api/courses/${doomed.course.id}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(await counts()).toEqual(Array(10).fill(1));
    expect(await Course.exists({ _id: kept.course._id })).toBeTruthy();
    for (const f of doomed.files) expect(existsSync(f)).toBe(false);
    for (const f of kept.files) expect(existsSync(f)).toBe(true);
  });

  it("refuses students and other lecturers' courses", async () => {
    const lect = await createLecturer();
    const { course } = await fullCourse(lect._id, mkdtempSync(path.join(tmpdir(), 'cc-delete-')));
    await createLecturer('other@uni.ac.il');
    await User.create({ email: 'dana@uni.ac.il', passwordHash: await hashPassword('secret123'), role: 'student' });

    const other = await api().delete(`/api/courses/${course.id}`).set('Authorization', `Bearer ${await loginToken('other@uni.ac.il')}`);
    expect(other.status).toBe(404);
    const student = await api().delete(`/api/courses/${course.id}`).set('Authorization', `Bearer ${await loginToken('dana@uni.ac.il')}`);
    expect(student.status).toBe(403);
    expect(await counts()).toEqual(Array(10).fill(1));
  });
});
