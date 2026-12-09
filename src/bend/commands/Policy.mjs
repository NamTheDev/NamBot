function word_to_u32(w) {
  let x = 0;
  for (let i = 0; w.$ === "WCon"; i++) {
    x |= Number(w.head) << i;
    w = w.tail;
  }
  return x >>> 0;
}

function u32_to_word(x) {
  let w = {$: "WNil"};
  for (let i = 31; i >= 0; i--) {
    w = {$: "WCon", head: ((x >>> i) & 1) === 1, tail: w};
  }
  return w;
}

function cmp_new(a, b) {
  return {$: a < b ? "LT" : a === b ? "EQ" : "GT"};
}

function nat_divmod(a, b) {
  return b === 0 ? {$: "Tuple", fst: 0, snd: a}
    : {$: "Tuple", fst: Math.trunc(a / b), snd: a % b};
}

function nat_chk(n) {
  if (n > 281474976710655) {
    throw "bend: a Nat past the largest immediate 2^48-1";
  }
  return n;
}

function nat_in(n) {
  if (!Number.isInteger(n) || n < 0 || n > 2 ** 53) {
    throw "bend: expected a Nat host number: an integer from 0 to 2^53";
  }
  return n;
}

function f32_show(x) {
  let s = "nan";
  for (let p = 1; x === x && p <= 9 && f32_round(s) !== x; p += 1) {
    s = String(Number(x.toExponential(p - 1)));
  }
  return (Object.is(x, -0) ? "-0" : s).replace("Infinity", "inf");
}

function f32_bits(x) {
  return new Uint32Array(new Float32Array([x]).buffer)[0];
}

function f32_from_bits(u) {
  return new Float32Array(new Uint32Array([u]).buffer)[0];
}

function f32_read(s) {
  const re = /^[\t\n\v\f\r ]*[+-]?((\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?|inf(inity)?|nan)$/i;
  const v = f32_round(s.replace(/inf\w*/i, "Infinity"));
  return re.test(s) ? {$: "Some", value: v} : {$: "None"};
}

const f32_round = function f32_round(s) {
  const d = Number(s);
  const a = Math.abs(d);
  const f = Math.fround(a);
  const g = 2 * a - Math.min(f, 2 ** 128);
  if (g === f || Math.fround(g) !== g || g === Infinity) {
    return Math.sign(d) * f;
  }
  let k = 0;
  while (a * 2 ** k % 1 !== 0) {
    k += 1;
  }
  const [, i, r, e] = /(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(s);
  const n = Number(e ?? 0) - r.length;
  const x = BigInt(i + r) * 2n ** BigInt(k) * 10n ** BigInt(Math.max(n, 0));
  const y = BigInt(a * 2 ** k) * 10n ** BigInt(Math.max(-n, 0));
  return Math.sign(d) * (x === y || x > y !== g > f ? f : g);
};

const char_new = function char_new(c) {
  return c < 55296 || c >= 57344 && c <= 1114111 ? String.fromCodePoint(c) : String.fromCharCode(56320, c >>> 22, c >>> 11 & 2047, c & 2047);
};

function char_len(s, at = 0) {
  return s[at] === "\uDC00" ? 4 : s.codePointAt(at) > 0xFFFF ? 2 : 1;
}

function char_code(s) {
  return s.length < 4 ? s.codePointAt(0)
    : (s.charCodeAt(1) << 22 | s.charCodeAt(2) << 11 | s.charCodeAt(3)) >>> 0;
}

function string_contains(s, p) {
  // A match must start at a Char boundary, not inside a packed U32 code.
  for (let at = 0; at <= s.length; at += char_len(s, at)) {
    if (s.startsWith(p, at)) {
      return true;
    }
  }
  return false;
}

function str_out(s) {
  return s.replace(/\uDC00[^]{3}/gu, "\uFFFD");
}

function str_in(s) {
  return s.replace(/\p{Cs}/gu, "\uFFFD");
}

// Array
// =====

function array_new(d, v) {
  if (d > 31) {
    throw "bend: an array past the deepest block class 31";
  }
  return Array(2 ** d).fill(v);
}

function array_node(a, b) {
  if (a.length !== b.length) {
    throw "bend: runtime fail-stop";
  }
  return a.concat(b);
}

function array_rmw(a, i, f) {
  const at = i % a.length;
  const old = a[at];
  a[at] = f(old);
  return {$: "Tuple", fst: a, snd: old};
}

// Run
// ===

function run_tail(f, x) {
  return {$: "$JMP", f: f.j?.f === f ? f.j : f, x};
}

function run_clo(j) {
  const f = (x) => run_loop(j(x));
  f.j = j;
  j.f = f;
  return f;
}

function run_loop(r) {
  while (r !== null && typeof r === "object" && r.$ === "$JMP") {
    r = r.f(r.x);
  }
  return r;
}

function run_lib(f, n) {
  return (...a) => a.length < n ? run_lib((...b) => f(...a, ...b), n - a.length)
    : run_loop(f(...a));
}

// Effect
// ======

const $0eff = Object.create(null);

function io_eff(k, run) {
  if (arguments.length > 2) {
    throw new Error("bend: " + k + " takes no need: an effect that waits parks itself");
  }
  if (k in $0eff) {
    throw new Error("bend: two effects register " + k);
  }
  $0eff[k] = run;
}
// Program
// =======

function $ordinary(_actor_0, _home_0, _personal_0) {
  if (_actor_0.$ === "OtherUser") {
    return {$: "Deny"};
  } else {
    if (_home_0.$ === "No") {
      if (_personal_0.$ === "No") {
        return {$: "Deny"};
      } else {
        return {$: "Permit"};
      }
    } else {
      return {$: "Permit"};
    }
  }
}

function $owner_control(_actor_0, _scope_0, _guild_install_0, _user_install_0) {
  if (_actor_0.$ === "OtherUser") {
    return {$: "Deny"};
  } else {
    if (_scope_0.$ === "Elsewhere") {
      return {$: "Deny"};
    } else if (_scope_0.$ === "HomeGuild") {
      if (_guild_install_0.$ === "No") {
        return {$: "Deny"};
      } else {
        return {$: "Permit"};
      }
    } else {
      if (_user_install_0.$ === "No") {
        return {$: "Deny"};
      } else {
        return {$: "Permit"};
      }
    }
  }
}

function $guild_command(_actual_0, _registered_0, _strict_owner_0) {
  if (_actual_0.$ === "No") {
    return {$: "Deny"};
  } else {
    if (_registered_0.$ === "No") {
      return {$: "Deny"};
    } else {
      if (_strict_owner_0.$ === "No") {
        return {$: "Deny"};
      } else {
        return {$: "Permit"};
      }
    }
  }
}

function $reveal_access(_expired_0, _same_channel_0, _same_user_0) {
  if (_expired_0.$ === "No") {
    if (_same_channel_0.$ === "No") {
      return {$: "Deny"};
    } else {
      if (_same_user_0.$ === "No") {
        return {$: "Deny"};
      } else {
        return {$: "Permit"};
      }
    }
  } else {
    return {$: "Deny"};
  }
}

function $owner_operation(_busy_0, _has_wait_0) {
  if (_busy_0.$ === "No") {
    if (_has_wait_0.$ === "No") {
      return {$: "Proceed"};
    } else {
      return {$: "Throttle"};
    }
  } else {
    return {$: "Busy"};
  }
}

function $cooldown_ms(_command_0) {
  if (_command_0.$ === "MinecraftCommand") {
    return 10000;
  } else if (_command_0.$ === "StatusCommand") {
    return 5000;
  } else {
    return 1000;
  }
}
export default {
  "ordinary": run_lib((a0,a1,a2) => run_loop($ordinary(a0,a1,a2)), 3),
  "owner_control": run_lib((a0,a1,a2,a3) => run_loop($owner_control(a0,a1,a2,a3)), 4),
  "guild_command": run_lib((a0,a1,a2) => run_loop($guild_command(a0,a1,a2)), 3),
  "reveal_access": run_lib((a0,a1,a2) => run_loop($reveal_access(a0,a1,a2)), 3),
  "owner_operation": run_lib((a0,a1) => run_loop($owner_operation(a0,a1)), 2),
  "cooldown_ms": run_lib((a0) => run_loop($cooldown_ms(a0)), 1),
};
