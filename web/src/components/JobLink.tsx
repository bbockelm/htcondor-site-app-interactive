import { jobPagePath } from '../lib/sessions';

/** A session's job, linked to its page in the console. Quiet: most people never need it. */
export function JobLink({ jobId }: { jobId: string }) {
  return (
    <a className="job-link" href={jobPagePath(jobId)} data-testid="job-link">
      Job {jobId}
    </a>
  );
}
