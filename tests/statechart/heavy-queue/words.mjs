// Simon's words for a job's states and steps, for both views.
export const names = {
  new: "Not started",
  asked: "Asking",
  reading: "Joining",
  made: "Joining",
  waiting: "Waiting",
  running: "Running",
  sharing: "Running inside another job",
  orphan: "Running with no slot",
  done: "Ended",
  gaveup: "Gave up",
  killed: "Killed",
};
export const words = {
  Ask: "bercail heavy",
  AskInside: "asked inside a job",
  AskStray: "asked by a stray",
  Share: "shares its slot",
  ReadTickets: "locks the folder",
  LockFile: "gets a ticket",
  Take: "first, slot free",
  GiveUp: "waited too long",
  Finish: "command ends",
  Kill: "kill -9",
};
