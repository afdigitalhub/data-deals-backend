// Offline check against the passwords people (and attackers) try first. No network call, nothing leaves the server.
// Built from the most common entries of public breach lists, plus local words. Matching is case-insensitive,
// and a common word followed only by digits or ! (e.g. "Password123!", "ghana2024") also counts as common.
const WORDS = [
  'password', 'passw0rd', 'p@ssword', 'pass', 'qwerty', 'qwertyuiop', 'asdf', 'asdfgh', 'zxcvbn', 'abc', 'abcd', 'abcdef', 'iloveyou', 'admin', 'administrator',
  'welcome', 'letmein', 'login', 'master', 'monkey', 'dragon', 'football', 'baseball', 'soccer', 'shadow', 'sunshine', 'princess', 'superman', 'batman',
  'starwars', 'michael', 'jesus', 'jesuschrist', 'god', 'godisgood', 'blessed', 'blessing', 'love', 'lovely', 'secret', 'trustno', 'freedom', 'whatever',
  'hello', 'hellohello', 'test', 'tester', 'user', 'guest', 'changeme', 'default', 'root', 'access', 'computer', 'internet', 'samsung', 'iphone', 'android',
  'ghana', 'accra', 'kumasi', 'tamale', 'takoradi', 'blackstars', 'akwaaba', 'mtn', 'mtnghana', 'vodafone', 'telecel', 'airteltigo', 'momo', 'mobilemoney',
  'data', 'databundle', 'aigdata', 'aig', 'datadeals', 'datamart', 'money', 'cash', 'chelsea', 'arsenal', 'liverpool', 'manutd', 'barcelona', 'realmadrid',
  'kofi', 'kwame', 'kwaku', 'yaw', 'kojo', 'kwesi', 'ama', 'akua', 'abena', 'adwoa', 'yaa', 'afia', 'esi', 'mohammed', 'mohammad', 'ibrahim', 'fatima',
];
const EXACT = [
  '12345678', '123456789', '1234567890', '11111111', '00000000', '87654321', '12341234', '11223344', '1q2w3e4r', '1qaz2wsx', 'qwe123', 'qwerty123',
  'zaq12wsx', 'abc12345', 'a1b2c3d4', 'aa123456', 'q1w2e3r4', 'q1w2e3r4t5', '123qwe', '1q2w3e', 'p4ssw0rd', 'pa55word', 'passw0rd1',
];
const words = new Set(WORDS);
const exact = new Set(EXACT);

export function isCommonPassword(pw: string): boolean {
  const v = pw.trim().toLowerCase();
  if (exact.has(v)) return true;
  const m = /^([a-z@0]+?)[\d!.@#_-]*$/.exec(v);
  if (m && words.has(m[1].replace(/@/g, 'a').replace(/0/g, 'o')) ) return true;
  if (m && words.has(m[1])) return true;
  // Same character or simple sequences dressed up with one number: "aaaaaaa1", "abcdefg1"
  if (/^(.)\1{6,}\d*$/.test(v) || /^(abcdefgh?|abcdefg)\d+$/.test(v)) return true;
  return false;
}
