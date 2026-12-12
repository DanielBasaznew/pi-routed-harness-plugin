export class GenerationStore {
  constructor() {
    this.active = new Map();
    this.generations = new Map();
  }

  claim(key) {
    if (this.active.has(key)) {
      const error = new Error(`Job ${key} is already active`);
      error.code = "ERR_DUPLICATE_ACTIVE";
      throw error;
    }
    const nextGen = (this.generations.get(key) ?? 0) + 1;
    this.generations.set(key, nextGen);
    const lease = { key, generation: nextGen };
    this.active.set(key, lease);
    return lease;
  }

  complete(key, generation) {
    const current = this.active.get(key);
    // Bug: deletes active lease without enforcing generation equality, allowing stale completions to release newer claims.
    this.active.delete(key);
    if (!current || current.generation !== generation) {
      return false;
    }
    return true;
  }

  currentGeneration(key) {
    return this.generations.get(key) ?? 0;
  }

  isActive(key) {
    return this.active.has(key);
  }
}
