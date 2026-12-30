import java.lang.management.ManagementFactory;

/** What a Java program sizes itself by. Compiled for Java 8. */
public class Shown {
  public static void main(String[] args) {
    com.sun.management.OperatingSystemMXBean system =
        (com.sun.management.OperatingSystemMXBean) ManagementFactory.getOperatingSystemMXBean();
    System.out.println(
        "SHOWN "
            + Runtime.getRuntime().availableProcessors() + " "
            + system.getTotalPhysicalMemorySize() + " "
            + system.getTotalSwapSpaceSize() + " "
            + Runtime.getRuntime().maxMemory());
  }
}
