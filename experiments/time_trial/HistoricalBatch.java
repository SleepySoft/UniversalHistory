import de.unihd.dbs.heideltime.standalone.*;
import de.unihd.dbs.uima.annotator.heideltime.resources.Language;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

class HistoricalBatch {
    public static void main(String[] args) throws Exception {
        var parser = new HeidelTimeStandalone(Language.CHINESE, DocumentType.NARRATIVES,
                OutputType.TIMEML, args[0], POSTagger.NO, false);
        var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        for (String line; (line = input.readLine()) != null;) {
            var xml = parser.process(line, java.sql.Date.valueOf("2024-01-01"));
            System.out.println("OUT " + Base64.getEncoder().encodeToString(xml.getBytes(StandardCharsets.UTF_8)));
        }
    }
}
