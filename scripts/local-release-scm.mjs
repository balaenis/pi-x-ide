// ABOUTME: Feeds in-memory commits to the release-please manifest planner.
// ABOUTME: Reads repository files and never creates a pull request, tag, or release.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FileNotFoundError } from "release-please/build/src/errors/index.js";

export class LocalReleaseScm {
  constructor(root, commits, releases) {
    this.repository = { owner: "local", repo: "pi-x-ide" };
    this.root = root;
    this.commits = commits;
    this.releases = releases;
  }

  async getFileContents(path) {
    return this.getFileContentsOnBranch(path, "main");
  }

  async getFileContentsOnBranch(path, _branch) {
    try {
      const parsedContent = await readFile(join(this.root, path), "utf8");
      return { sha: "local", content: parsedContent, parsedContent };
    } catch (error) {
      if (error && error.code === "ENOENT") {
        throw new FileNotFoundError(path);
      }
      throw error;
    }
  }

  async getFileJson(path, branch) {
    const file = await this.getFileContentsOnBranch(path, branch);
    return JSON.parse(file.parsedContent);
  }

  *mergeCommitIterator() {
    for (const commit of this.commits) yield commit;
  }

  *releaseIterator() {
    for (const release of this.releases) yield release;
  }

  *tagIterator() {
    for (const release of this.releases) {
      yield { name: release.tagName, sha: release.sha };
    }
  }

  *pullRequestIterator() {}

  findFilesByFilename() {
    return [];
  }

  findFilesByFilenameAndRef() {
    return [];
  }

  findFilesByGlob() {
    return [];
  }

  findFilesByGlobAndRef() {
    return [];
  }

  findFilesByExtension() {
    return [];
  }

  findFilesByExtensionAndRef() {
    return [];
  }

  commitsSince() {
    return this.commits;
  }

  refuse(action) {
    throw new Error(`Local release planner cannot ${action}`);
  }

  createPullRequest() {
    return this.refuse("create a pull request");
  }

  updatePullRequest() {
    return this.refuse("update a pull request");
  }

  getPullRequest() {
    return this.refuse("read a hosted pull request");
  }

  createRelease() {
    return this.refuse("create a release");
  }

  commentOnIssue() {
    return this.refuse("comment");
  }

  removeIssueLabels() {
    return this.refuse("remove labels");
  }

  addIssueLabels() {
    return this.refuse("add labels");
  }

  generateReleaseNotes() {
    return this.refuse("generate hosted release notes");
  }

  createFileOnNewBranch() {
    return this.refuse("write a branch");
  }

  buildChangeSet() {
    return this.refuse("build a hosted change set");
  }
}
