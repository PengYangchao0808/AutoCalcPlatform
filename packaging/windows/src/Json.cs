using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Web.Script.Serialization;

namespace AcpLauncher
{
    /// <summary>Small dependency-free JSON writer (C# 5 / .NET Framework 4.x).</summary>
    internal sealed class JsonWriter
    {
        private readonly StringBuilder _builder = new StringBuilder();
        private bool _needComma;

        public void StartObject()
        {
            Prefix();
            _builder.Append('{');
            _needComma = false;
        }

        public void EndObject()
        {
            _builder.Append('}');
            _needComma = true;
        }

        public void StartArray()
        {
            Prefix();
            _builder.Append('[');
            _needComma = false;
        }

        public void EndArray()
        {
            _builder.Append(']');
            _needComma = true;
        }

        public void Name(string name)
        {
            Prefix();
            AppendQuoted(name);
            _builder.Append(':');
            _needComma = false;
        }

        public void String(string value)
        {
            Prefix();
            if (value == null)
            {
                _builder.Append("null");
            }
            else
            {
                AppendQuoted(value);
            }
            _needComma = true;
        }

        public void Number(long value)
        {
            Prefix();
            _builder.Append(value.ToString(CultureInfo.InvariantCulture));
            _needComma = true;
        }

        public void Boolean(bool value)
        {
            Prefix();
            _builder.Append(value ? "true" : "false");
            _needComma = true;
        }

        public void Null()
        {
            Prefix();
            _builder.Append("null");
            _needComma = true;
        }

        public override string ToString()
        {
            return _builder.ToString();
        }

        private void Prefix()
        {
            if (_needComma)
            {
                _builder.Append(',');
            }
            _needComma = false;
        }

        private void AppendQuoted(string value)
        {
            _builder.Append('"');
            for (int i = 0; i < value.Length; i++)
            {
                char ch = value[i];
                switch (ch)
                {
                    case '"': _builder.Append("\\\""); break;
                    case '\\': _builder.Append("\\\\"); break;
                    case '\b': _builder.Append("\\b"); break;
                    case '\f': _builder.Append("\\f"); break;
                    case '\n': _builder.Append("\\n"); break;
                    case '\r': _builder.Append("\\r"); break;
                    case '\t': _builder.Append("\\t"); break;
                    default:
                        if (ch < 0x20)
                        {
                            _builder.Append("\\u");
                            _builder.Append(((int)ch).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            _builder.Append(ch);
                        }
                        break;
                }
            }
            _builder.Append('"');
        }
    }

    internal static class JsonUtil
    {
        public static Dictionary<string, object> ParseObject(string text)
        {
            if (string.IsNullOrEmpty(text))
            {
                throw new FormatException("empty JSON body");
            }
            object value = new JavaScriptSerializer().DeserializeObject(text);
            Dictionary<string, object> result = value as Dictionary<string, object>;
            if (result == null)
            {
                throw new FormatException("JSON body is not an object");
            }
            return result;
        }

        public static string GetString(Dictionary<string, object> values, string name)
        {
            if (values == null || !values.ContainsKey(name) || values[name] == null)
            {
                return null;
            }
            return Convert.ToString(values[name], CultureInfo.InvariantCulture);
        }

        public static int GetInt(Dictionary<string, object> values, string name)
        {
            if (values == null || !values.ContainsKey(name) || values[name] == null)
            {
                return 0;
            }
            try
            {
                return Convert.ToInt32(values[name], CultureInfo.InvariantCulture);
            }
            catch (Exception)
            {
                return 0;
            }
        }

        public static string Escape(string value)
        {
            JsonWriter writer = new JsonWriter();
            writer.String(value);
            string quoted = writer.ToString();
            return quoted.Substring(1, quoted.Length - 2);
        }
    }
}
