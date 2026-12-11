/**
 * 注册全部内置工具。副作用：import 即向注册表里填工具。
 * 单独一个模块是为了避免 registry ↔ builtin 的循环引用（ESM 静态导入提升会踩 TDZ）。
 */
import "./builtin/webFetch";
import "./builtin/writeMemo";