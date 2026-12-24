// 注册全部内置工具（副作用模块：import 即向注册表填工具）。
//
// 为什么要单独一个文件：
// registry ↔ builtin 之间存在 ESM 循环引用：builtin 需要 `registerTool`
// （来自 registry），registry 又可能在初始化时枚举内置工具。如果把这些 import
// 挪回 registry.ts 底部，ESM 静态导入提升会踩到 TDZ（临时死区）报错。
//
// 因此本模块专司"副作用注册"，使用方只需在需要工具前 import 它一次：
//   import "../tools/registerBuiltins";        // graph.ts 顶部 / 测试里都要显式引
//   const names = listTools().map(t => t.name); // 才有内容
import "./builtin/webFetch";
import "./builtin/webSearch";
import "./builtin/writeMemo";
import "./builtin/fileList";
import "./builtin/fileRead";
import "./builtin/docRead";
import "./builtin/docTransform";
import "./builtin/askUser";
import "./builtin/createSkill";
import "./builtin/shellRun";
import "./builtin/fileEdit";
import "./builtin/grep";
import "./builtin/glob";
import "./builtin/git";