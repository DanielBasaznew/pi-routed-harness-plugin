// Bubblewrap installs this classic BPF filter after its namespace and mount setup.
// Docker's outer profile permits the setup calls. The test and its descendants
// lose those permissions, including the exact namespace clone that starts bwrap.
export function harborTestSeccomp(): Buffer {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("The Harbor coding sandbox requires x86-64 Linux.");
  }

  const loadWord = 0x20;
  const equal = 0x15;
  const bitsSet = 0x45;
  const ret = 0x06;
  const deny = 0x00050001; // SECCOMP_RET_ERRNO | EPERM
  const allow = 0x7fff0000;
  const kill = 0x80000000;
  // Linux x86-64 syscall numbers: unshare, setns, pivot_root, mount, umount2.
  const setupCalls = [272, 308, 155, 165, 166];
  const instructions = [
    [loadWord, 0, 0, 4], // seccomp_data.arch
    [equal, 1, 0, 0xc000003e], // AUDIT_ARCH_X86_64
    [ret, 0, 0, kill],
    [loadWord, 0, 0, 0], // seccomp_data.nr
    [bitsSet, 0, 1, 0x40000000], // x32 syscall bit
    [ret, 0, 0, kill],
    ...setupCalls.flatMap((syscall) => [[equal, 0, 1, syscall], [ret, 0, 0, deny]]),
    [equal, 0, 3, 56], // clone; Docker continues to return ENOSYS for clone3
    [loadWord, 0, 0, 16], // low word of seccomp_data.args[0], the clone flags
    [bitsSet, 0, 1, 0x7e020000], // namespace flags
    [ret, 0, 0, deny],
    [ret, 0, 0, allow],
  ];

  const filter = Buffer.alloc(instructions.length * 8);
  for (const [index, [code, onMatch, onMismatch, value]] of instructions.entries()) {
    const offset = index * 8;
    filter.writeUInt16LE(code, offset);
    filter.writeUInt8(onMatch, offset + 2);
    filter.writeUInt8(onMismatch, offset + 3);
    filter.writeUInt32LE(value, offset + 4);
  }
  return filter;
}
